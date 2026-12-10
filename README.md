# K1C 2025 Panel: Fluidd + camera in OrcaSlicer (no root)

**[Leia em português →](LEIA-ME.md)**

Brings back a full web interface (Fluidd) **and the live camera** in OrcaSlicer's **Device** tab for the **Creality K1C 2025**. That revision ships without a web UI, so the Device tab only shows `404 Not Found`.

No root, no firmware changes, nothing is installed on the printer. A small local server runs on your PC.

> [!IMPORTANT]
> **Tested on a single printer:** a Creality **K1C 2025** running firmware **`V1.0.0.24.20250826S`**, with OrcaSlicer 2.5.2 on Windows 11.
> Treat it as a **starting point for the community**, not a finished product. If you have another firmware or another Creality model, please test it and [report what happened](../../issues/new?template=compatibility-report.md), whether it worked or not, and help improve it. See [Contributing](#contributing).

![Fluidd running against a K1C 2025: print progress, live camera, temperatures](docs/painel-fluidd.jpg)

## Why the Device tab shows 404

The 2025 revision of the K1C (firmware `V1.0.0.x`) has no web interface on port 80 and no root access. It still exposes:

| Port | Service |
|------|---------|
| 7125 | Moonraker-compatible API (Creality's own "nexusp") |
| 8000 | WebRTC camera (signalling via `POST /call/webrtc_local`, base64 JSON) |
| 9999 | Status WebSocket used by Creality Print |

Serving Fluidd locally is not enough on its own:

- The API doesn't announce the `webcam` component and lacks `server.webcams.*`, so Fluidd hides all cameras.
- The camera uses a custom WebRTC handshake that no Fluidd camera type understands.
- `server.database.list` is unimplemented, which shows an error toast.
- Some responses are malformed JSON (for example `access.get_user` ends with an extra `}`), which breaks Fluidd's message handling.

## What this project does

`painel/server.js` is a small Node.js server (one dependency, [`ws`](https://github.com/websockets/ws)) that:

- serves the **official Fluidd release** (downloaded and SHA256-checked by the installer, never modified);
- proxies the printer API (HTTP and WebSocket);
- implements `server.webcams.*` locally (cameras are stored in `painel/webcams.json`) and adds the `webcam` component to `server.info`;
- returns an empty result for `server.database.list` when the printer refuses it;
- repairs malformed JSON frames from the printer (extra closing braces, several objects in one frame);
- translates Fluidd's **WebRTC (go2rtc)** camera protocol to the K1C camera, so video plays natively in Fluidd (fullscreen, rotate, flip);
- serves a standalone camera page at `/k1c-cam/`.

It listens on `127.0.0.1` only, so nothing is exposed to your network.

## Install (Windows)

1. Install **Node.js LTS** (version 18 or newer) from <https://nodejs.org>, or run `winget install OpenJS.NodeJS.LTS`.
2. Download **`painel-k1c-vX.Y.Z.zip`** from the [latest release](../../releases/latest) (or use **Code → Download ZIP**) and extract it somewhere permanent, for example `Documents\painel-k1c`.
3. Turn the printer on and double-click **`instalar.cmd`**.
   - It finds the printer on your network, or asks for its IP.
   - It downloads Fluidd and installs the dependency.
   - It starts the panel and offers to start it with Windows.
   - If Windows warns about the file, click **More info → Run anyway**.
4. In **OrcaSlicer**, click the Wi-Fi/connection icon next to the printer name:
   - **Host type:** `CrealityPrint`, **Hostname:** the printer IP. Uploading works as before.
   - **Device UI:** `http://127.0.0.1:4408`, or the address the installer printed.
5. Open the **Device** tab.

When the Device UI field is filled in, OrcaSlicer opens it in the Device tab instead of the printer's IP.

### Everyday files

| File | Purpose |
|------|---------|
| `instalar.cmd` | Install or repair. Run it again if the printer's IP changes. |
| `Iniciar Painel K1C.vbs` | Start the panel in the background (no window). |
| `Parar Painel K1C.cmd` | Stop the panel. |
| `Abrir Painel K1C.url` / `Abrir Camera K1C.url` | Open Fluidd or the camera in your browser (default port 4408). |
| `desinstalar.cmd` | Stop the panel and remove it from Windows startup. |
| `painel/config.json` | Printer IP and ports (created by the installer). |
| `painel/painel.log` | Log file. |

## Install (macOS / Linux, manual)

```bash
git clone https://github.com/victorm3nd3s/k1c-2025-fluidd.git && cd k1c-2025-fluidd
curl -L -o fluidd.zip https://github.com/fluidd-core/fluidd/releases/download/v1.38.2/fluidd.zip
unzip fluidd.zip -d fluidd && rm fluidd.zip
cd painel && npm ci --omit=dev
cp config.example.json config.json   # set "printerIp"
node server.js                       # then open http://127.0.0.1:4408
```

## Tested with

| | Version |
|---|---|
| Printer | Creality **K1C 2025** (the revision without root and without a web UI) |
| Printer firmware | **`V1.0.0.24.20250826S`** (API `nexusp v0.1.1`) |
| Slicer | OrcaSlicer 2.5.2 |
| PC | Windows 11, Node.js 24 |
| Fluidd | v1.38.2 (official release) |

That is the **only** setup it has been tested on. Other K1C 2025 firmware in the `V1.0.0.x` line will *probably* work. Other Creality printers that use the same "nexusp" API and `webrtc_local` camera (K1 SE 2025, Hi, K2…) *might* work, but they are untested. A firmware update can change the API at any time.

## Contributing

This project exists so that K1C 2025 owners can keep using OrcaSlicer without Creality Print. It works on the setup above, and the community can make it work for more people:

- **Compatibility reports.** Open an issue with the [compatibility template](../../issues/new?template=compatibility-report.md) (model, firmware, OS, what worked). Reports of what works are just as useful as reports of what doesn't.
- **Bugs in the printer API.** The server already works around several quirks of Creality's API. If you find another one, the `painel/painel.log` file shows which method the printer refused.
- **Ideas that would help:**
  - test it and adjust it for other Creality models;
  - an installer for macOS and Linux;
  - detect automatically when the printer's IP changes;
  - more translations.
- **Pull requests are welcome.** Keep the panel free of changes to the printer and to Fluidd itself; everything should stay on the PC side.

## Troubleshooting

- **Device tab still shows 404.** The Device UI field is empty, or the panel isn't running. Open `http://127.0.0.1:4408` in a browser to check.
- **The camera stays on "connecting".** Give it 10–20 s. The camera can be slow when Creality Print or Creality Cloud is also streaming. You can also test the printer's own page at `http://PRINTER_IP:8000/`.
- **The printer's IP changed.** Run `instalar.cmd` again; it finds the printer again. To prevent it, set a DHCP reservation for the printer in your router.
- **Port 4408 is already in use.** The installer picks the next free port and prints the address to use.
- See `painel/painel.log` for details.

## Disclaimer

This is an unofficial community project. It is **not affiliated with, endorsed by or sponsored by Creality**. Firmware updates may change the printer API at any time. Use at your own risk.

Fluidd is a separate project ([fluidd-core/fluidd](https://github.com/fluidd-core/fluidd), GPL-3.0). It is not included in this repository; the installer downloads the official release.

## License

[MIT](LICENSE)
