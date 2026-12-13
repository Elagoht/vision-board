# Vision Board

A vision board editor that runs entirely in your browser. Lay out polaroid cards on a cork board, connect them with pins and string, and download the result as desktop wallpapers (16:10 and 16:9 PNG).

- Cards: text (first line bold, following lines dimmed), optional image with crop/zoom, rotation, size
- Topic labels, pins, strings with adjustable sag; select an area to recolor pins and strings at once
- Safe area: margins for the menu bar, taskbar and desktop icons (macOS, Windows and Linux presets, or custom)
- Backgrounds: dark or light cork, chalkboard, felt, a solid color, or your own image
- Undo / redo, layouts linked between the two screen ratios
- Export as a single JSON file (images included) plus two PNG wallpapers; import a JSON back

## Privacy

The server stores nothing and receives nothing; it only serves static files. Boards and images live in each user's **own browser** (`localStorage`), and the PNGs are rendered in the browser too.

That means:

- A board does not sync between browsers or devices; move it with **Export** → **Import**.
- Clearing browser data deletes the board: keep the exported JSON as a backup.
- `localStorage` holds about 5 MB per site. Images are resized and compressed when added (cards: longest side 1200 px, at most 400 KB; background: 2560 px, 1 MB). Usage is shown in the editor's status line.

## Running

Requires Go 1.22 or newer. The app (`web/`) is embedded in the binary, so the single file is all you need.

```sh
make run                 # http://127.0.0.1:6758
make build               # ./vision-board
./vision-board -addr 0.0.0.0:6758
```

Set the listen address with the `-addr` flag or the `VISION_BOARD_ADDR` environment variable (default `127.0.0.1:6758`). The root URL opens the editor.

## Deploying with systemd

`deploy/install.sh` builds the binary for the server's architecture, copies it over with `scp` and installs it as a systemd service over `ssh` (you need sudo rights on the server). Run it again to upgrade.

```sh
deploy/install.sh user@server.example.com
deploy/install.sh --addr 127.0.0.1:9000 --port 2222 user@server.example.com
deploy/install.sh --uninstall user@server.example.com
```

Or by hand:

```sh
make dist                                            # dist/vision-board-linux-amd64 and -arm64
sudo install -m 0755 dist/vision-board-linux-amd64 /usr/local/bin/vision-board
sudo install -m 0644 deploy/vision-board.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vision-board
```

The service runs as a dynamic user with a read-only file system and a restricted set of system calls. By default it listens on `127.0.0.1:6758` only, so nothing is exposed directly. Publish it through a Cloudflare Tunnel or a reverse proxy, which also provides HTTPS.

With a Cloudflare Tunnel (`/etc/cloudflared/config.yml`), no inbound port needs to be open:

```yaml
tunnel: <tunnel-id>
credentials-file: /etc/cloudflared/<tunnel-id>.json
ingress:
  - hostname: board.example.com
    service: http://127.0.0.1:6758
  - service: http_status:404
```

Or with Caddy:

```text
board.example.com {
    reverse_proxy 127.0.0.1:6758
}
```

To change the address, run `sudo systemctl edit vision-board` and add:

```ini
[Service]
Environment=VISION_BOARD_ADDR=127.0.0.1:9000
```

## Usage

| Shortcut | Action |
| --- | --- |
| `M` `I` `P` `S` | Move, Image, Pin and String tools |
| Drag | Move a card; drag on empty space to select pins and strings |
| Wheel / `Shift`+wheel | Rotate / rotate finely |
| `Alt`+wheel | Resize |
| Arrow keys / `Shift`+arrows | Nudge the selected card |
| Double-click | Edit text (`Enter` adds a dimmed line) |
| `F` / `B` | Bring to front / send to back |
| `Delete` or `Backspace` | Delete the selection |
| `Alt`+click | Delete a pin or string |
| `Esc` | Clear the selection |
| `Ctrl`/`⌘`+`Z` | Undo |
| `Ctrl`/`⌘`+`Y`, `⌘`+`Shift`+`Z` | Redo |

Letter shortcuts follow the letter printed on the key, on any keyboard layout.

Drop an image from your computer onto a card to make it the card's image, or onto empty space to create a new card. With nothing selected, the right panel (or **⚙ Board**) holds the safe area and background settings.

## Development

```text
main.go            server (embedded files, security headers)
web/
  playground.html  editor (loads the board page in an iframe)
  index.html       board page (?edit=1 editing, ?r=16x10|16x9 ratio)
  board.js/.css    renders the board
  editor.js        editing interactions, undo
  store.js         localStorage, image compression, import/export, settings
  export-png.js    in-browser PNG rendering
deploy/            systemd unit, install script
scripts/verify.mjs headless Chrome board check (optional)
```

There is no build step for the web app: edit the files under `web/` and restart `make run`.

```sh
make test
```

## License

Copyright (C) 2026 Furkan Baytekin

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, version 3. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

The [Caveat](https://github.com/googlefonts/caveat) typeface in `web/fonts/` is distributed under the SIL Open Font License 1.1 (`web/fonts/OFL.txt`).
