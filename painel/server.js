'use strict';
/*
 * Painel K1C - servidor local para a Creality K1C 2025 (firmware v1.0.0.x, sem root).
 *
 * A K1C 2025 nao tem mais interface web (porta 80 da 404), mas ainda expoe:
 *   - :7125  API compativel com Moonraker ("nexusp")
 *   - :8000  camera WebRTC (sinalizacao em POST /call/webrtc_local, JSON em base64)
 *
 * Este servidor:
 *   1. serve o Fluidd (pasta ../fluidd, sem modificar nada nela);
 *   2. repassa a API (HTTP e WebSocket) para a impressora;
 *   3. completa o que a API da Creality nao tem: os metodos server.webcams.*
 *      (lista de cameras guardada em webcams.json, aqui no PC) e o componente
 *      "webcam" no server.info, sem o qual o Fluidd esconde as cameras;
 *   4. traduz o WebRTC "go2rtc" do Fluidd para o formato da camera da K1C
 *      (WebSocket em /k1c-cam/api/ws) e serve um visualizador em /k1c-cam/.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const BASE_DIR = __dirname;
const FLUIDD_DIR = path.resolve(BASE_DIR, '..', 'fluidd');
const CONFIG_FILE = path.join(BASE_DIR, 'config.json');
const WEBCAMS_FILE = path.join(BASE_DIR, 'webcams.json');
const CAMERA_PAGE = path.join(BASE_DIR, 'camera.html');
const LOG_FILE = path.join(BASE_DIR, 'painel.log');

const VERSION = require('./package.json').version;

const cfg = Object.assign(
  {
    printerIp: '',
    moonrakerPort: 7125,
    cameraPort: 8000,
    listenHost: '127.0.0.1',
    listenPort: 4408,
  },
  readJson(CONFIG_FILE, {})
);
if (process.env.K1C_IP) cfg.printerIp = process.env.K1C_IP;
if (process.env.K1C_PORT) cfg.listenPort = Number(process.env.K1C_PORT);

const API_PREFIXES = ['/server/', '/printer/', '/machine/', '/access/', '/api/', '/debug/'];
const CAM_PREFIX = '/k1c-cam/';
const GATHER_QUIET_MS = 300; // espera sem novos candidatos ICE antes de enviar a oferta
const GATHER_MAX_MS = 1500; // tempo maximo juntando candidatos ICE

// ---------------------------------------------------------------- utilidades

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function log(...args) {
  const line = `${new Date().toLocaleString('pt-BR')} ${args.join(' ')}`;
  console.log(line);
  try {
    const st = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : null;
    if (st && st.size > 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.old');
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {
    /* log nunca derruba o servidor */
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('corpo muito grande'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function wsSend(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

// ----------------------------------------------------------- cameras (local)

const WEBCAM_DEFAULTS = {
  name: '',
  location: 'printer',
  service: 'webrtc-go2rtc',
  enabled: true,
  icon: 'mdiWebcam',
  target_fps: 15,
  target_fps_idle: 5,
  stream_url: '',
  snapshot_url: '',
  flip_horizontal: false,
  flip_vertical: false,
  rotation: 0,
  aspect_ratio: '16:9',
  extra_data: {},
  source: 'database',
};

function normalizeWebcam(input, existing) {
  const cam = Object.assign({}, WEBCAM_DEFAULTS, existing || {});
  for (const key of Object.keys(WEBCAM_DEFAULTS)) {
    if (input[key] !== undefined && input[key] !== null) cam[key] = input[key];
  }
  cam.name = String(cam.name || '').trim();
  cam.enabled = cam.enabled === true || cam.enabled === 'true';
  cam.flip_horizontal = cam.flip_horizontal === true || cam.flip_horizontal === 'true';
  cam.flip_vertical = cam.flip_vertical === true || cam.flip_vertical === 'true';
  cam.target_fps = Number(cam.target_fps) || 15;
  cam.target_fps_idle = Number(cam.target_fps_idle) || 5;
  cam.rotation = [0, 90, 180, 270].includes(Number(cam.rotation)) ? Number(cam.rotation) : 0;
  if (typeof cam.extra_data !== 'object' || Array.isArray(cam.extra_data)) cam.extra_data = {};
  cam.source = 'database';
  cam.uid = (existing && existing.uid) || input.uid || crypto.randomUUID();
  return cam;
}

function loadWebcams() {
  const list = readJson(WEBCAMS_FILE, null);
  if (Array.isArray(list)) return list;
  const defaults = [normalizeWebcam({ name: 'K1C', stream_url: CAM_PREFIX })];
  writeJsonAtomic(WEBCAMS_FILE, defaults);
  return defaults;
}

let webcams = loadWebcams();
const apiClients = new Set();

function broadcastWebcamsChanged() {
  const msg = JSON.stringify({ jsonrpc: '2.0', method: 'notify_webcams_changed', params: [{ webcams }] });
  for (const c of apiClients) wsSend(c, msg);
}

function findWebcam(params) {
  if (params.uid) return webcams.find((w) => w.uid === params.uid);
  if (params.name) return webcams.find((w) => w.name === params.name);
  return undefined;
}

// Implementa server.webcams.* como o Moonraker. Retorna { result } ou { error }.
function handleWebcamMethod(method, params) {
  params = params || {};
  switch (method) {
    case 'server.webcams.list':
      return { result: { webcams } };
    case 'server.webcams.get_item': {
      const cam = findWebcam(params);
      return cam ? { result: { webcam: cam } } : { error: { code: 404, message: 'Webcam not found' } };
    }
    case 'server.webcams.post_item': {
      const existing = findWebcam(params);
      const cam = normalizeWebcam(params, existing);
      if (!cam.name) return { error: { code: 400, message: 'Parameter "name" is required' } };
      if (webcams.some((w) => w.name === cam.name && w.uid !== cam.uid)) {
        return { error: { code: 400, message: `Webcam "${cam.name}" already exists` } };
      }
      webcams = existing ? webcams.map((w) => (w.uid === cam.uid ? cam : w)) : [...webcams, cam];
      writeJsonAtomic(WEBCAMS_FILE, webcams);
      log(`camera salva: ${cam.name} (${cam.service} ${cam.stream_url})`);
      broadcastWebcamsChanged();
      return { result: { webcam: cam } };
    }
    case 'server.webcams.delete_item': {
      const cam = findWebcam(params);
      if (!cam) return { error: { code: 404, message: 'Webcam not found' } };
      webcams = webcams.filter((w) => w.uid !== cam.uid);
      writeJsonAtomic(WEBCAMS_FILE, webcams);
      log(`camera removida: ${cam.name}`);
      broadcastWebcamsChanged();
      return { result: { webcam: cam } };
    }
    case 'server.webcams.test': {
      const cam = findWebcam(params);
      if (!cam) return { error: { code: 404, message: 'Webcam not found' } };
      return { result: { name: cam.name, snapshot_reachable: false } };
    }
    default:
      return { error: { code: 404, message: 'Method not found' } };
  }
}

// Respostas substitutas para metodos que a API da Creality recusa ("Method unimplemented").
// So entram em acao quando a impressora devolve erro: se um firmware futuro
// implementar o metodo, a resposta real passa direto.
const FALLBACKS = {
  'server.database.list': () => ({ namespaces: ['fluidd', 'webcams'], backups: [] }),
};

// O Fluidd so ativa cameras se o server.info listar o componente "webcam".
function patchServerInfo(result) {
  if (result && Array.isArray(result.components) && !result.components.includes('webcam')) {
    result.components.push('webcam');
  }
}

// Conserta frames invalidos da API da Creality:
//   - varios JSONs grudados ('{...}{...}')  -> separa em partes;
//   - fechamento sobrando ('{...}}', visto no access.get_user) -> ignora o excesso.
// Se nao conseguir separar com seguranca, devolve o texto inteiro.
function splitJsonStream(text) {
  const parts = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' || ch === ']') {
      if (depth === 0) continue; // fechamento sobrando fora de qualquer objeto
      depth--;
      if (depth === 0 && start >= 0) {
        parts.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  if (depth !== 0 || parts.length === 0) return [text];
  return parts;
}

let brokenFrames = 0;
function noteBrokenFrame(raw, partCount) {
  brokenFrames++;
  // Registra as primeiras ocorrencias (e depois 1 a cada 100) para diagnostico.
  if (brokenFrames <= 3 || brokenFrames % 100 === 0) {
    log(`frame da impressora com JSON invalido #${brokenFrames} (${raw.length} bytes, ${partCount} parte(s)): ${raw.slice(0, 300)}`);
  }
}

// ------------------------------------------------------------- proxy da API

function proxyHttp(req, res, transformJson) {
  const headers = Object.assign({}, req.headers, { host: `${cfg.printerIp}:${cfg.moonrakerPort}` });
  delete headers.origin;
  delete headers.referer;
  if (transformJson) delete headers['accept-encoding'];

  const upstream = http.request(
    { host: cfg.printerIp, port: cfg.moonrakerPort, method: req.method, path: req.url, headers, timeout: 30000 },
    (upRes) => {
      const outHeaders = Object.assign({}, upRes.headers);
      delete outHeaders.connection;
      delete outHeaders['keep-alive'];
      if (!transformJson) {
        res.writeHead(upRes.statusCode || 502, outHeaders);
        upRes.pipe(res);
        return;
      }
      const chunks = [];
      upRes.on('data', (c) => chunks.push(c));
      upRes.on('end', () => {
        let body = Buffer.concat(chunks);
        try {
          const obj = JSON.parse(body.toString('utf8'));
          transformJson(obj);
          body = Buffer.from(JSON.stringify(obj));
        } catch {
          /* devolve como veio */
        }
        delete outHeaders['transfer-encoding'];
        outHeaders['content-length'] = body.length;
        res.writeHead(upRes.statusCode || 502, outHeaders);
        res.end(body);
      });
    }
  );
  upstream.on('timeout', () => upstream.destroy(new Error('tempo esgotado')));
  upstream.on('error', (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: { code: 502, message: `Impressora inacessivel (${cfg.printerIp}): ${err.message}` } });
    } else {
      res.destroy();
    }
  });
  req.pipe(upstream);
}

async function handleWebcamHttp(req, res, url) {
  const method = 'server.webcams.' + url.pathname.slice('/server/webcams/'.length);
  const params = Object.fromEntries(url.searchParams.entries());
  if (req.method === 'POST' || req.method === 'DELETE') {
    const text = await readBody(req);
    if (text.trim()) {
      try {
        Object.assign(params, JSON.parse(text));
      } catch {
        return sendJson(res, 400, { error: { code: 400, message: 'JSON invalido' } });
      }
    }
  }
  const out = handleWebcamMethod(method, params);
  if (out.error) return sendJson(res, out.error.code || 400, out);
  return sendJson(res, 200, out);
}

// WebSocket da API: repassa tudo, intercepta server.webcams.* e ajusta server.info.
const wssApi = new WebSocketServer({ noServer: true, perMessageDeflate: false });

wssApi.on('connection', (client, req) => {
  apiClients.add(client);
  const query = new URL(req.url, 'http://x').search;
  const upstream = new WebSocket(`ws://${cfg.printerIp}:${cfg.moonrakerPort}/websocket${query}`, {
    perMessageDeflate: false,
    handshakeTimeout: 8000,
  });
  const queue = [];
  const serverInfoIds = new Set();
  const pendingMethods = new Map(); // id -> metodo, para registrar o que a impressora recusa

  const sendUp = (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else if (upstream.readyState === WebSocket.CONNECTING) queue.push([data, isBinary]);
  };

  upstream.on('open', () => {
    for (const [data, isBinary] of queue) upstream.send(data, { binary: isBinary });
    queue.length = 0;
  });

  upstream.on('message', (data, isBinary) => {
    if (isBinary) {
      if (client.readyState === WebSocket.OPEN) client.send(data, { binary: true });
      return;
    }
    const raw = data.toString('utf8');
    let pieces;
    try {
      pieces = [[raw, JSON.parse(raw)]];
    } catch {
      // A API da Creality as vezes manda dois JSONs grudados no mesmo frame,
      // o que quebra o JSON.parse do Fluidd. Separa e manda um por frame.
      const parts = splitJsonStream(raw);
      pieces = parts.map((p) => {
        try {
          return [p, JSON.parse(p)];
        } catch {
          return [p, null];
        }
      });
      noteBrokenFrame(raw, parts.length);
    }
    for (const [text, msg] of pieces) wsSend(client, rewriteUpstream(text, msg));
  });

  // Ajusta respostas da impressora: metodos substitutos, componente "webcam" e log de recusas.
  const rewriteUpstream = (text, msg) => {
    if (!msg || msg.id === undefined) return text;
    const method = pendingMethods.get(msg.id);
    pendingMethods.delete(msg.id);
    let changed = false;
    if (msg.error && method && FALLBACKS[method]) {
      delete msg.error;
      msg.result = FALLBACKS[method]();
      changed = true;
    } else if (msg.error && method) {
      log(`impressora recusou ${method}: ${msg.error.message || JSON.stringify(msg.error)}`);
    }
    if (serverInfoIds.has(msg.id)) {
      serverInfoIds.delete(msg.id);
      patchServerInfo(msg.result);
      changed = true;
    }
    return changed ? JSON.stringify(msg) : text;
  };

  client.on('message', (data, isBinary) => {
    if (!isBinary) {
      const text = data.toString('utf8');
      let msg = null;
      try {
        msg = JSON.parse(text);
      } catch {
        /* repassa como veio */
      }
      if (msg && typeof msg.method === 'string') {
        if (msg.method.startsWith('server.webcams.')) {
          const out = handleWebcamMethod(msg.method, msg.params);
          if (msg.id !== undefined) wsSend(client, Object.assign({ jsonrpc: '2.0', id: msg.id }, out));
          return;
        }
        if (msg.id !== undefined) {
          if (pendingMethods.size > 500) pendingMethods.clear();
          pendingMethods.set(msg.id, msg.method);
          if (msg.method === 'server.info') serverInfoIds.add(msg.id);
        }
      }
      sendUp(text, false);
      return;
    }
    sendUp(data, true);
  });

  let closing = false;
  const closeBoth = () => {
    closing = true;
    apiClients.delete(client);
    if (client.readyState === WebSocket.OPEN) client.close(1001, 'upstream closed');
    if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
  };
  client.on('close', closeBoth);
  client.on('error', closeBoth);
  upstream.on('close', closeBoth);
  upstream.on('error', (err) => {
    if (!closing) log(`API WebSocket: erro falando com a impressora: ${err.message}`);
    closeBoth();
  });
});

// ------------------------------------------------------------------- camera

function injectCandidates(sdp, candidates) {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const existing = new Set(lines.filter((l) => l.startsWith('a=candidate:')).map((l) => l.slice(2)));
  const extra = [...new Set(candidates)]
    .map((c) => (c.startsWith('candidate:') ? c : 'candidate:' + c))
    .filter((c) => !existing.has(c))
    .map((c) => 'a=' + c);
  const mIndex = lines.findIndex((l) => l.startsWith('m='));
  if (mIndex < 0) return sdp;
  let end = lines.findIndex((l, i) => i > mIndex && l.startsWith('m='));
  if (end < 0) end = lines.length;
  const section = lines.slice(mIndex, end);
  const tail = section.includes('a=end-of-candidates') ? [] : ['a=end-of-candidates'];
  lines.splice(end, 0, ...extra, ...tail);
  return lines.join(eol) + eol;
}

async function negotiateCamera(offerSdp) {
  const body = Buffer.from(JSON.stringify({ type: 'offer', sdp: offerSdp }), 'utf8').toString('base64');
  const res = await fetch(`http://${cfg.printerIp}:${cfg.cameraPort}/call/webrtc_local`, {
    method: 'POST',
    headers: { 'Content-Type': 'plain/text' },
    body,
    signal: AbortSignal.timeout(10000),
  });
  const text = (await res.text()).trim();
  if (!res.ok) throw new Error(`camera respondeu HTTP ${res.status}`);
  let answer;
  try {
    answer = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  } catch {
    throw new Error('resposta invalida da camera');
  }
  if (!answer || answer.type !== 'answer' || !answer.sdp) throw new Error('a camera nao devolveu uma resposta WebRTC');
  return answer.sdp;
}

// Emula o WebSocket do go2rtc (/api/ws) que o Fluidd usa para WebRTC.
const wssCam = new WebSocketServer({ noServer: true, perMessageDeflate: false });

wssCam.on('connection', (ws) => {
  let offer = null;
  let deadline = 0;
  let timer = null;
  let sent = false;
  const candidates = [];

  const fire = async () => {
    if (sent || !offer) return;
    sent = true;
    try {
      const answer = await negotiateCamera(injectCandidates(offer, candidates));
      wsSend(ws, { type: 'webrtc/answer', value: answer });
    } catch (err) {
      log(`camera: falha na negociacao WebRTC: ${err.message}`);
      wsSend(ws, { type: 'error', value: err.message });
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(fire, Math.max(0, Math.min(GATHER_QUIET_MS, deadline - Date.now())));
  };

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    if (msg.type === 'webrtc/offer' && typeof msg.value === 'string' && !offer) {
      offer = msg.value;
      deadline = Date.now() + GATHER_MAX_MS;
      schedule();
    } else if (msg.type === 'webrtc/candidate' && typeof msg.value === 'string' && msg.value) {
      candidates.push(msg.value);
      if (offer && !sent) schedule();
    }
  });
  ws.on('close', () => clearTimeout(timer));
  ws.on('error', () => clearTimeout(timer));
});

// ------------------------------------------------------- arquivos estaticos

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function sendFile(req, res, file, stat) {
  const ext = path.extname(file).toLowerCase();
  const immutable = file.startsWith(path.join(FLUIDD_DIR, 'assets') + path.sep);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'metodo nao permitido' });
  const file = path.normalize(path.join(FLUIDD_DIR, pathname));
  if (file !== FLUIDD_DIR && !file.startsWith(FLUIDD_DIR + path.sep)) return sendJson(res, 403, { error: 'proibido' });

  fs.stat(file, (err, stat) => {
    if (!err && stat.isFile()) return sendFile(req, res, file, stat);
    // Rotas do Fluidd (SPA): qualquer caminho sem extensao cai no index.html.
    if (!path.extname(pathname)) {
      const index = path.join(FLUIDD_DIR, 'index.html');
      return fs.stat(index, (e2, st2) => {
        if (e2) return sendJson(res, 500, { error: `Fluidd nao encontrado em ${FLUIDD_DIR}` });
        sendFile(req, res, index, st2);
      });
    }
    sendJson(res, 404, { error: 'nao encontrado' });
  });
}

// ------------------------------------------------------------------ servidor

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return sendJson(res, 400, { error: 'URL invalida' });
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendJson(res, 400, { error: 'URL invalida' });
  }

  try {
    if (pathname === '/k1c-cam') {
      res.writeHead(301, { location: CAM_PREFIX });
      return res.end();
    }
    if (pathname === CAM_PREFIX || pathname === CAM_PREFIX + 'index.html') {
      const stat = fs.statSync(CAMERA_PAGE);
      return sendFile(req, res, CAMERA_PAGE, stat);
    }
    if (pathname === '/k1c-painel/status') {
      return sendJson(res, 200, {
        painel: 'ok',
        versao: VERSION,
        pasta: BASE_DIR,
        printerIp: cfg.printerIp,
        moonraker: `http://${cfg.printerIp}:${cfg.moonrakerPort}`,
        camera: `http://${cfg.printerIp}:${cfg.cameraPort}/`,
        webcams: webcams.length,
        clientesConectados: apiClients.size,
        framesConsertados: brokenFrames,
      });
    }
    if (pathname.startsWith('/server/webcams/')) return await handleWebcamHttp(req, res, url);
    if (pathname === '/server/info') return proxyHttp(req, res, (obj) => patchServerInfo(obj.result));
    if (API_PREFIXES.some((p) => pathname.startsWith(p))) return proxyHttp(req, res);
    return serveStatic(req, res, pathname);
  } catch (err) {
    log(`erro em ${req.method} ${req.url}: ${err.stack || err}`);
    if (!res.headersSent) sendJson(res, 500, { error: String(err.message || err) });
    else res.destroy();
  }
});

server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/websocket') {
    wssApi.handleUpgrade(req, socket, head, (ws) => wssApi.emit('connection', ws, req));
  } else if (pathname === CAM_PREFIX + 'api/ws') {
    wssCam.handleUpgrade(req, socket, head, (ws) => wssCam.emit('connection', ws, req));
  } else {
    socket.destroy();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log(`A porta ${cfg.listenPort} ja esta em uso: o painel provavelmente ja esta rodando.`);
    process.exit(0);
  }
  log(`erro no servidor: ${err.stack || err}`);
  process.exit(1);
});

process.on('uncaughtException', (err) => log(`erro inesperado: ${err.stack || err}`));
process.on('unhandledRejection', (err) => log(`erro inesperado (promise): ${err && err.stack ? err.stack : err}`));

if (!cfg.printerIp) {
  log('IP da impressora nao configurado: rode o instalar.cmd ou preencha "printerIp" em painel/config.json.');
  process.exit(1);
}
if (!fs.existsSync(path.join(FLUIDD_DIR, 'index.html'))) {
  log(`Fluidd nao encontrado em ${FLUIDD_DIR}: rode o instalar.cmd.`);
  process.exit(1);
}

server.listen(cfg.listenPort, cfg.listenHost, () => {
  log(`Painel K1C v${VERSION} rodando em http://${cfg.listenHost}:${cfg.listenPort}  ->  impressora ${cfg.printerIp}`);
});
