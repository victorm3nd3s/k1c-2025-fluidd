# Painel K1C 2025: Fluidd + câmera no OrcaSlicer (sem root)

**[Read in English →](README.md)**

Devolve a interface web completa (Fluidd) **e a câmera ao vivo** na aba **Dispositivo** do OrcaSlicer para a **Creality K1C 2025**. Essa revisão veio sem interface web e só mostra `404 Not Found` nessa aba.

Não precisa de root e não altera o firmware: nada é instalado na impressora. Um servidorzinho roda no seu PC.

> [!IMPORTANT]
> **Testado em uma única impressora:** uma Creality **K1C 2025** com firmware **`V1.0.0.24.20250826S`**, usando OrcaSlicer 2.5.2 no Windows 11.
> Encare como **um ponto de partida para a comunidade**, não como um produto pronto. Se você tem outro firmware ou outro modelo da Creality, teste e [conte o resultado](../../issues/new?template=compatibility-report.md), funcionando ou não. Assim todo mundo ajuda a melhorar. Veja [Como contribuir](#como-contribuir).

![Fluidd conectado a uma K1C 2025: progresso da impressão, câmera ao vivo, temperaturas](docs/painel-fluidd.jpg)

## Por que a aba Dispositivo dá 404

A K1C 2025 (firmware `V1.0.0.x`) não tem interface web na porta 80 nem acesso root. Mas ainda expõe:

| Porta | O que é |
|-------|---------|
| 7125 | API compatível com Moonraker ("nexusp", da própria Creality) |
| 8000 | Câmera WebRTC (sinalização em `POST /call/webrtc_local`, JSON em base64) |
| 9999 | WebSocket de status usado pelo Creality Print |

Só rodar o Fluidd no PC não basta:

- A API não anuncia o componente `webcam` nem tem `server.webcams.*`, então o Fluidd esconde as câmeras.
- A câmera usa uma negociação WebRTC própria, que nenhum tipo de câmera do Fluidd entende.
- O `server.database.list` não existe e aparece um aviso de erro.
- Algumas respostas vêm com JSON quebrado, e isso atrapalha o Fluidd. Por exemplo, o `access.get_user` termina com uma `}` sobrando.

## O que este projeto faz

`painel/server.js` é um servidor Node.js pequeno, com uma única dependência ([`ws`](https://github.com/websockets/ws)), que:

- serve o **Fluidd oficial**, baixado e conferido por SHA256 pelo instalador e nunca modificado;
- repassa a API da impressora (HTTP e WebSocket);
- implementa `server.webcams.*` no PC (as câmeras ficam em `painel/webcams.json`) e adiciona o componente `webcam` ao `server.info`;
- devolve uma resposta vazia para o `server.database.list` quando a impressora recusa;
- conserta os pacotes de JSON quebrados que a impressora manda (chaves sobrando, vários objetos juntos);
- traduz o protocolo de câmera **WebRTC (go2rtc)** do Fluidd para a câmera da K1C, então o vídeo roda nativo no Fluidd, com tela cheia, girar e espelhar;
- serve uma página só da câmera em `/k1c-cam/`.

Só aceita conexões do próprio PC (`127.0.0.1`); nada fica exposto na sua rede.

## Instalação (Windows)

1. Instale o **Node.js LTS** (versão 18 ou mais nova) em <https://nodejs.org>, ou rode `winget install OpenJS.NodeJS.LTS`.
2. Baixe o **`painel-k1c-vX.Y.Z.zip`** do [release mais recente](../../releases/latest) (ou use **Code → Download ZIP**) e extraia num lugar fixo, por exemplo `Documentos\painel-k1c`.
3. Ligue a impressora e dê dois cliques em **`instalar.cmd`**.
   - Ele acha a impressora na rede (ou pergunta o IP).
   - Baixa o Fluidd e instala a dependência.
   - Liga o painel e oferece iniciar junto com o Windows.
   - Se o Windows avisar sobre o arquivo, clique em **Mais informações → Executar assim mesmo**.
4. No **OrcaSlicer**, clique no ícone de Wi-Fi/conexão ao lado do nome da impressora:
   - **Tipo de host:** `CrealityPrint`; **Hostname:** o IP da impressora. Assim o envio de arquivos continua igual.
   - **Device UI:** `http://127.0.0.1:4408`, ou o endereço que o instalador mostrou.
5. Abra a aba **Dispositivo**.

Quando o campo Device UI está preenchido, o OrcaSlicer abre esse endereço na aba Dispositivo no lugar do IP da impressora.

### Arquivos do dia a dia

| Arquivo | Para quê |
|---------|----------|
| `instalar.cmd` | Instala ou conserta. Rode de novo se o IP da impressora mudar. |
| `Iniciar Painel K1C.vbs` | Liga o painel em segundo plano, sem janela. |
| `Parar Painel K1C.cmd` | Desliga o painel. |
| `Abrir Painel K1C.url` / `Abrir Camera K1C.url` | Abre o Fluidd ou só a câmera no navegador (porta padrão 4408). |
| `desinstalar.cmd` | Desliga o painel e tira ele da inicialização do Windows. |
| `painel/config.json` | IP da impressora e portas (criado pelo instalador). |
| `painel/painel.log` | Log. |

## Instalação manual (macOS / Linux)

```bash
git clone https://github.com/victorm3nd3s/k1c-2025-fluidd.git && cd k1c-2025-fluidd
curl -L -o fluidd.zip https://github.com/fluidd-core/fluidd/releases/download/v1.38.2/fluidd.zip
unzip fluidd.zip -d fluidd && rm fluidd.zip
cd painel && npm ci --omit=dev
cp config.example.json config.json   # coloque o "printerIp"
node server.js                       # depois abra http://127.0.0.1:4408
```

## Testado com

| | Versão |
|---|---|
| Impressora | Creality **K1C 2025** (a revisão sem root e sem interface web) |
| Firmware da impressora | **`V1.0.0.24.20250826S`** (API `nexusp v0.1.1`) |
| Fatiador | OrcaSlicer 2.5.2 |
| PC | Windows 11, Node.js 24 |
| Fluidd | v1.38.2 (release oficial) |

Esse é o **único** conjunto testado até agora. Outras versões `V1.0.0.x` da K1C 2025 *provavelmente* funcionam. Outras impressoras Creality com a mesma API "nexusp" e a câmera `webrtc_local` (K1 SE 2025, Hi, K2…) *talvez* funcionem, mas não foram testadas. Uma atualização de firmware pode mudar a API a qualquer momento.

## Como contribuir

Este projeto existe para que quem tem uma K1C 2025 continue usando o OrcaSlicer sem depender do Creality Print. Ele funciona no conjunto acima, e a comunidade pode fazer ele funcionar para mais gente:

- **Relatos de compatibilidade.** Abra uma issue com o [modelo de compatibilidade](../../issues/new?template=compatibility-report.md): modelo, firmware, sistema e o que funcionou. Contar que funcionou ajuda tanto quanto contar que deu problema.
- **Bugs da API da impressora.** O servidor já contorna vários defeitos da API da Creality. Se você achar outro, o `painel/painel.log` mostra qual método a impressora recusou.
- **Ideias que ajudariam:**
  - testar e ajustar para outros modelos da Creality;
  - instalador para macOS e Linux;
  - detectar sozinho quando o IP da impressora muda;
  - mais traduções.
- **Pull requests são bem-vindos.** Mantenha o painel sem alterações na impressora e no próprio Fluidd; tudo deve continuar rodando no PC.

## Problemas comuns

- **A aba Dispositivo continua com 404.** O campo Device UI está vazio, ou o painel não está ligado. Abra `http://127.0.0.1:4408` no navegador para conferir.
- **A câmera fica em "connecting".** Espere de 10 a 20 s. A câmera pode demorar se o Creality Print ou o Creality Cloud também estiver transmitindo. Teste também a página da própria impressora em `http://IP_DA_IMPRESSORA:8000/`.
- **O IP da impressora mudou.** Rode o `instalar.cmd` de novo; ele acha a impressora de novo. Para não acontecer mais, faça uma reserva de DHCP (IP fixo) para a impressora no roteador.
- **A porta 4408 já está em uso.** O instalador escolhe a próxima porta livre e mostra o endereço certo.
- Detalhes ficam em `painel/painel.log`.

## Aviso

Projeto comunitário e não oficial. **Não tem vínculo nem apoio da Creality.** Atualizações de firmware podem mudar a API da impressora a qualquer momento. Use por sua conta e risco.

O Fluidd é um projeto separado ([fluidd-core/fluidd](https://github.com/fluidd-core/fluidd), GPL-3.0). Ele não está incluído neste repositório; o instalador baixa o release oficial.

## Licença

[MIT](LICENSE)
