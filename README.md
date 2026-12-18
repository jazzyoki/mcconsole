# MC Console

A self-hosted web console to monitor and manage several Minecraft Java Edition servers from one place. It's built for servers that are only reachable on a private network, such as a [Tailscale](https://tailscale.com) tailnet.

![MC Console overview: three servers with health, players, ping and uptime, and a live activity feed](docs/screenshots/overview.png)

- **Overview** of all servers: health, players online, ping, uptime and version, plus a live activity feed.
- **Server pages** for each server: online players (kick, ban), live server settings, game rules, allowlist, operators, bans, broadcast messages, save and stop.
- **Console** with free-form commands, command history and saved commands.
- **Settings** (top right): dark or light theme, the version you run and a link to this repository.

MC Console uses two protocols that are built into the Minecraft server itself, so you don't need to install a mod or plugin. That's why it works with vanilla servers as well as with Spigot, Paper, Fabric, Forge, NeoForge and other modded servers, as long as they run Minecraft 1.21.9 or newer:

| Protocol | Used for | Needs |
| --- | --- | --- |
| **MSMP**, the Minecraft Server Management Protocol (JSON-RPC 2.0 over WebSocket) | Status, players, settings, game rules, access lists, live events | Minecraft **1.21.9** or newer |
| **RCON**, Minecraft's remote console (TCP) | Free-form console commands | Optional |

There is no TPS or CPU monitoring by design. A server's health comes from whether MSMP is reachable, what the server reports, how fast it answers, and (if set up) whether RCON is reachable.

## Contents

- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Setup](#setup)
  - [1. Enable MSMP and RCON on your server](#1-enable-msmp-and-rcon-on-your-server)
  - [2. Find the MSMP secret and the RCON password](#2-find-the-msmp-secret-and-the-rcon-password)
  - [3. Install MC Console](#3-install-mc-console)
  - [4. Add your servers](#4-add-your-servers)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Security](#security)
- [Development](#development)
- [License](#license)

## Screenshots

These show MC Console with the fake test server that comes with it (see [Development](#development)). Click an image for the full size.

<table>
  <tr>
    <td width="50%"><a href="docs/screenshots/server-overview.png"><img src="docs/screenshots/server-overview.png" alt="Server page with players, ping, uptime and recent events"></a><br><sub><b>Server page:</b> who is online, ping, uptime, last save and recent events</sub></td>
    <td width="50%"><a href="docs/screenshots/players.png"><img src="docs/screenshots/players.png" alt="Players tab with kick and ban buttons"></a><br><sub><b>Players:</b> who is online and for how long, with kick and ban</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="docs/screenshots/settings.png"><img src="docs/screenshots/settings.png" alt="Settings tab with live server settings"></a><br><sub><b>Settings:</b> MOTD, difficulty, view distance and more, applied live</sub></td>
    <td width="50%"><a href="docs/screenshots/game-rules.png"><img src="docs/screenshots/game-rules.png" alt="Game rules tab with toggles and number fields"></a><br><sub><b>Game rules:</b> switch rules on and off or set their values</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="docs/screenshots/access.png"><img src="docs/screenshots/access.png" alt="Access tab with allowlist, operators and bans"></a><br><sub><b>Access:</b> allowlist, operators, player and IP bans</sub></td>
    <td width="50%"><a href="docs/screenshots/console.png"><img src="docs/screenshots/console.png" alt="Console tab with RCON commands and MSMP events"></a><br><sub><b>Console:</b> RCON commands with history and saved commands, next to live events</sub></td>
  </tr>
</table>

<details>
<summary>Adding a server</summary>

![The Add server dialog, with a server.properties snippet that updates as you type](docs/screenshots/add-server.png)

</details>

## How it works

```
Browser ──HTTP──▶ MC Console backend (Node.js) ──MSMP (WebSocket)──▶ Minecraft server(s)
                  · stores the secrets           ──RCON (TCP)───────▶
                  · live updates to the browser
```

The backend keeps one MSMP connection, and optionally one RCON connection, open to each server. It asks each server for its status every few seconds and turns MSMP notifications (player joined, world saved, …) into a live event feed. Secrets and passwords are stored only on the backend, in `servers.json` in the data folder with file mode 0600. They are never sent back to the browser.

## Setup

You need:

- one or more Minecraft Java servers on **1.21.9 or newer**, with access to their files (to edit `server.properties`)
- a machine that can reach those servers (for example a machine in the same tailnet) to run MC Console, with **Docker**, or **Node.js 22+** to run it from source

### 1. Enable MSMP and RCON on your server

Stop the Minecraft server and open `server.properties` in the server's folder. If you use a hosting panel (Pterodactyl, Crafty, AMP, …), open it in the panel's file manager. Set these keys:

```properties
# --- MSMP: management (required) ---
management-server-enabled=true
management-server-host=100.64.0.12      # the IP to listen on: use the server's tailnet/LAN IP
management-server-port=25585            # any free port (the default 0 picks a random port at every start)
management-server-secret=               # leave empty to let Minecraft generate one, or paste your own
management-server-tls-enabled=false     # see "TLS" below

# --- RCON: console commands (optional) ---
enable-rcon=true
rcon.port=25575
rcon.password=choose-a-long-random-password
```

| Key | What to put there |
| --- | --- |
| `management-server-host` | The default `localhost` only accepts connections from the server itself. Use the IP that MC Console will connect to, for example the server's Tailscale IP (`tailscale ip -4` shows it). `0.0.0.0` listens on all interfaces. Avoid that unless a firewall protects the port. |
| `management-server-port` | A fixed port. With the default `0`, Minecraft picks a new random port every time it starts. |
| `management-server-secret` | Exactly **40 letters and digits**. If you leave it empty, Minecraft generates one when it starts and writes it into `server.properties`. See [step 2](#2-find-the-msmp-secret-and-the-rcon-password). |
| `management-server-tls-enabled` | Defaults to `true`, which also needs a keystore (see TLS below). Inside a tailnet or a trusted LAN, `false` is fine. |
| `rcon.password` | Required when `enable-rcon=true`. Use a long random string. |

To generate a secret yourself, run one of these. Each one prints 40 letters and digits:

```sh
# Linux / macOS
tr -dc 'A-Za-z0-9' </dev/urandom | head -c 40; echo
```

```powershell
# Windows PowerShell 7
$c = [char[]]'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
-join (1..40 | ForEach-Object { $c[[Security.Cryptography.RandomNumberGenerator]::GetInt32(62)] })
```

The **Generate** buttons in MC Console's "Add server" dialog do the same.

Start the server again. To check that both ports are open, run this on the server:

```sh
ss -tlnp | grep -E ':(25585|25575)\b'
```

**TLS (optional).** To use `wss://` instead of `ws://`, create a PKCS12 keystore:

```sh
keytool -genkeypair -alias mcconsole -keyalg RSA -keysize 2048 -storetype PKCS12 -keystore management.p12 -validity 3650
```

Then set `management-server-tls-enabled=true`, `management-server-tls-keystore=management.p12` and `management-server-tls-keystore-password=…`.

The certificate is self-signed, so MC Console has to be told which certificate to trust. Show its SHA-256 fingerprint on the server:

```sh
keytool -list -v -keystore management.p12 | grep SHA256
```

In MC Console, turn on **Use TLS** and click **Test connection**. The test shows the fingerprint of the certificate it got. If it matches the one from `keytool`, click **Trust this certificate** (or paste the fingerprint into **Trusted certificate**). MC Console then connects only to a server with exactly that certificate, and checks it before it sends the secret. **Skip the certificate check** accepts any certificate. Don't use it: anyone who can intercept the connection would get the secret.

> **Note:** RCON is not encrypted and listens on all network interfaces. Never forward the RCON port or the MSMP port to the internet. Reach them only over your tailnet or LAN.

### 2. Find the MSMP secret and the RCON password

MC Console needs both values. They are in the server's `server.properties`:

```properties
management-server-secret=Ab3...   # 40 characters
rcon.password=...
```

**On the server (Linux)**: run this in the server folder:

```sh
grep -E '^(management-server-secret|rcon\.password)=' server.properties
```

**Over SSH**, from your own machine:

```sh
ssh user@your-server "grep -E '^(management-server-secret|rcon\.password)=' /path/to/server/server.properties"
```

**On Windows**, in PowerShell in the server folder:

```powershell
Select-String -Path .\server.properties -Pattern '^(management-server-secret|rcon\.password)='
```

**Server running in Docker**: run the same command inside the container:

```sh
docker exec <container> grep -E '^(management-server-secret|rcon\.password)=' /data/server.properties
```

(`/data` is where the popular `itzg/minecraft-server` image keeps the server files. Other images may use a different folder.)

**Hosting panel**: open `server.properties` in the panel's file manager and copy the two values.

A few things to know:

- If `management-server-secret` is still empty, start the server once. Minecraft then generates the secret and saves it into `server.properties`.
- Treat both values like passwords: anyone who has them can control your server. MC Console stores them only on its backend. You can't read them back through the web UI.
- To change them, edit `server.properties` and restart the Minecraft server. Then open the server in MC Console, click the gear icon and enter the new values. Fields you leave empty keep the saved value.

### 3. Install MC Console

#### Option A: Docker (recommended)

On a machine that can reach your servers (for example any machine in your tailnet):

1. Get the code:

   ```sh
   git clone https://github.com/jazzyoki/mcconsole.git
   cd mcconsole
   ```

2. Set the login for the web UI in `docker-compose.yml`, under `environment:`. Replace the `${...}` expressions with your own values:

   ```yaml
       environment:
         ADMIN_USERNAME: admin
         ADMIN_PASSWORD: my-long-random-password   # at least 8 characters
   ```

   You can also leave `docker-compose.yml` as it is and put the values in a `.env` file next to it (`ADMIN_PASSWORD=my-long-random-password`). That keeps your settings out of the tracked file, so `git pull` never conflicts with them.

3. Start it:

   ```sh
   docker compose up -d --build
   ```

Open `http://<that machine>:8080` and log in with your username and password.

**Who can reach it:** by default MC Console listens on every network interface of the host (`HOST: 0.0.0.0`), your LAN included. To accept connections only over Tailscale, set `HOST` to the machine's Tailscale IP (`tailscale ip -4`). Behind `tailscale serve`, set it to `127.0.0.1` ([HTTPS on your tailnet](#https-on-your-tailnet-optional)). A firewall rule for the port works too. With a Tailscale IP, MC Console can only start once Tailscale is up; until then the container restarts and tries again.

The compose file uses **host networking**, so the container can reach your servers through the host's Tailscale connection and resolve MagicDNS names. Server configs are kept in the Docker volume `mcconsole-data`.

If `docker compose` stops with `Set ADMIN_PASSWORD in docker-compose.yml or in .env`, the password isn't set yet. If the container keeps restarting, `docker compose logs` shows why, for example a password shorter than 8 characters.

**Example `docker-compose.yml`** with every setting written out. Values in this file override `.env`. Write a `$` in a value as `$$`, because Compose reads `$` as the start of a variable.

```yaml
services:
  mcconsole:
    build: .                      # builds the image from this folder
    image: mcconsole:latest
    container_name: mcconsole
    restart: unless-stopped
    network_mode: host            # reach your servers through the host's Tailscale connection
    environment:
      ADMIN_USERNAME: admin
      ADMIN_PASSWORD: change-me   # required: at least 8 characters (MC Console refuses to start with "change-me")
      PORT: 8080                  # port for the web UI and API
      HOST: 0.0.0.0               # address to listen on: your Tailscale IP to stay on the tailnet, 127.0.0.1 behind `tailscale serve`
      COOKIE_SECURE: "false"      # "true" when served over HTTPS, e.g. behind `tailscale serve`
      TRUST_PROXY: ""             # "loopback" behind `tailscale serve`; empty when nothing is in front
      POLL_INTERVAL_MS: 5000      # how often each server is asked for its status
      DEGRADED_PING_MS: 100       # MSMP round trip (ms) above which a server counts as "degraded"
      SESSION_DAYS: 7             # how long a login lasts
      LOG_LEVEL: info             # debug, info, warn or error
    volumes:
      - mcconsole-data:/data      # server configs and the session key

volumes:
  mcconsole-data:
```

To update to a new version:

```sh
git pull
docker compose up -d --build
```

Settings in MC Console shows which version you run; [Releases](https://github.com/jazzyoki/mcconsole/releases) lists what changed. Changing a value in `docker-compose.yml` or `.env` takes effect after `docker compose up -d`. Changing `ADMIN_PASSWORD` logs out every open session.

#### Option B: From source with Node.js

```sh
git clone https://github.com/jazzyoki/mcconsole.git
cd mcconsole
npm ci
npm run build
cp .env.example .env      # set ADMIN_PASSWORD
npm start                 # serves the UI and API on :8080
```

To run it as a systemd service (adjust the paths and the user):

```ini
# /etc/systemd/system/mcconsole.service
[Unit]
Description=MC Console
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
WorkingDirectory=/opt/mcconsole/server
EnvironmentFile=/opt/mcconsole/.env
Environment=DATA_DIR=/var/lib/mcconsole
ExecStart=/usr/bin/node dist/index.js
User=mcconsole
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

#### HTTPS on your tailnet (optional)

`tailscale serve` can put MC Console behind HTTPS with a valid certificate on your tailnet:

```sh
tailscale serve --bg 8080
```

Then set `COOKIE_SECURE` to `true`, `TRUST_PROXY` to `loopback` and `HOST` to `127.0.0.1` (in `docker-compose.yml` or `.env`) and restart MC Console. With `HOST` on loopback, the plain HTTP port is no longer reachable from other machines; everyone goes through HTTPS. `TRUST_PROXY` lets MC Console see who is really logging in, so the login limit counts each user separately rather than everyone behind the proxy as one. Only set it when a proxy is in front: otherwise anyone could fake their address and get around the limit.

### 4. Add your servers

In MC Console, click **Add server** and fill in:

| Field | Value | From `server.properties` |
| --- | --- | --- |
| Display name | Any name | |
| Host | The server's IP or host name, as MC Console's machine reaches it | `management-server-host` |
| MSMP port | e.g. `25585` | `management-server-port` |
| MSMP secret | 40 characters | `management-server-secret` |
| Use TLS | Same as the server | `management-server-tls-enabled` |
| Trusted certificate | With TLS and a self-signed certificate: its SHA-256 fingerprint ([TLS](#1-enable-msmp-and-rcon-on-your-server)) | |
| RCON port | e.g. `25575` | `rcon.port` |
| RCON password | | `rcon.password` |

Click **Test connection**. You should see something like `MSMP: connected in 12 ms · 1.21.10 · 3 / 20 players` and `RCON: connected`. Then click **Add server**.

## Configuration

MC Console reads these environment variables. With Docker, set them under `environment:` in `docker-compose.yml` or in `.env` next to it ([example](#option-a-docker-recommended)). From source, set them in `.env`.

| Variable | Default | Description |
| --- | --- | --- |
| `ADMIN_PASSWORD` | *(required)* | Password for the web UI, at least 8 characters |
| `ADMIN_USERNAME` | `admin` | Username for the web UI |
| `PORT` | `8080` | Port for the web UI and API |
| `HOST` | `0.0.0.0` | Address to listen on. `0.0.0.0` is every interface; the Tailscale IP keeps MC Console on the tailnet; `127.0.0.1` behind `tailscale serve` |
| `COOKIE_SECURE` | `false` | Set to `true` when MC Console is served over HTTPS |
| `TRUST_PROXY` | *(empty)* | Proxies allowed to report the client address (`X-Forwarded-For`): `loopback` for `tailscale serve` on the same host, or addresses/CIDRs separated by commas. Leave empty when nothing is in front of MC Console |
| `POLL_INTERVAL_MS` | `5000` | How often each server's status is requested |
| `DEGRADED_PING_MS` | `100` | MSMP round-trip time above which a server counts as "degraded" |
| `SESSION_DAYS` | `7` | How long a login lasts |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where server configs are stored |
| `SESSION_SECRET` | *(generated)* | Signs login cookies. If empty, one is generated into `DATA_DIR` |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |

Changing `ADMIN_PASSWORD` logs out every open session.

## Troubleshooting

| Message in MC Console | Likely cause and fix |
| --- | --- |
| **Connection refused: is MSMP enabled on that port?** | MSMP is off, the port is wrong, or `management-server-host` is still `localhost`. Check `server.properties`, then restart the server. MSMP also needs Minecraft 1.21.9 or newer. |
| **Authentication failed: check the management secret** | The secret in MC Console doesn't match `management-server-secret`. Copy it again ([step 2](#2-find-the-msmp-secret-and-the-rcon-password)). If you set `management-server-allowed-origins`, try leaving it empty. That setting is for browser clients, and MC Console connects from its backend. |
| **Connection timed out** / **Host unreachable** | MC Console's machine can't reach the server. Check Tailscale on both machines (`tailscale ping <server>`) and any firewall. |
| **Host not found** | The host name doesn't resolve. In Docker, keep `network_mode: host` so MagicDNS works, or use the IP address. |
| **TLS handshake failed** | The TLS switch doesn't match the server's `management-server-tls-enabled`. |
| **The server's certificate is not trusted** | The certificate is self-signed (or its CA isn't trusted). Compare the fingerprint the test shows with `keytool -list -v` on the server, then click **Trust this certificate**. |
| **The server's certificate is not the trusted one** | The server presents a different certificate than the one you trusted, for example after you created a new keystore. Check it the same way and trust the new one. |
| **RCON authentication failed** | The RCON password doesn't match `rcon.password`. |
| **Connection refused: is RCON enabled on that port?** | `enable-rcon=false` or a different `rcon.port`. |
| Server stays **Starting** | MSMP is connected but the server hasn't finished loading yet. Large modpacks can take a while. |
| Server comes back after **Stop server** | Your service manager restarts it, for example systemd with `Restart=always`. MC Console only sends the stop request. |

## Security

- MC Console has full control over your servers. Run it only on a private network and use a strong `ADMIN_PASSWORD`.
- Never expose the MSMP or RCON ports, or MC Console itself, to the internet without extra protection.
- By default MC Console listens on every interface of its host. Set `HOST` to the Tailscale IP (or `127.0.0.1` behind `tailscale serve`) so only your tailnet can reach the login page.
- Logins are rate-limited (10 failed attempts per 15 minutes per IP). Sessions are signed cookies with `HttpOnly` and `SameSite=Strict`. Requests that change something need a custom header, which protects against CSRF.
- Console commands run over RCON with full console permissions.

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## Development

Requires Node.js 22 or newer.

```sh
npm install
cp .env.example .env              # set ADMIN_PASSWORD
npm run mock -w server            # optional: a fake Minecraft server (MSMP :25585, RCON :25575)
npm run dev                       # backend on :8080, web UI with hot reload on http://localhost:5173
```

With the mock running, add a server with host `127.0.0.1`, MSMP port `25585`, TLS off, secret `mocksecretmocksecretmocksecretmocksecret`, RCON port `25575` and RCON password `mockpassword`. The mock listens on `127.0.0.1` only. `MOCK_HOST`, `MOCK_MSMP_PORT`, `MOCK_RCON_PORT`, `MOCK_SECRET` and `MOCK_RCON_PASSWORD` change that; the mock doesn't print credentials you set this way, but don't use a real server's secret or password for it.

| Script | |
| --- | --- |
| `npm run dev` | Backend and web UI in watch mode |
| `npm run build` | Production build (`web/dist`, `server/dist`) |
| `npm start` | Run the production build |
| `npm run typecheck` | TypeScript checks for backend and frontend |
| `npm test` | Protocol tests (MSMP and RCON clients against fake servers) |

Project layout:

```
server/   Fastify backend
  src/msmp.ts      MSMP client (JSON-RPC over WebSocket)
  src/rcon.ts      RCON client
  src/manager.ts   one live connection per server, health, events
  src/routes.ts    REST API and the live update stream (server-sent events)
  scripts/         mock Minecraft server for development
web/      React + Vite frontend
shared/   TypeScript types shared by both
version.txt   the release version Settings shows (copied into the Docker image)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) if you'd like to help.

## Limitations

- MC Console can stop a server, but it can't start one. Starting is up to your service manager (for example systemd) or hosting panel.
- Only the settings MSMP exposes can be changed live. Other `server.properties` keys (seed, level type, ports, …) need a file edit and a restart.
- "Uptime" is the time since MC Console saw the server running.

## License

[MIT](LICENSE)
