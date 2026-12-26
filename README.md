# Screen 2 Screen

A self-hosted shared-screen workspace built on [Neko](https://github.com/m1k1o/neko) `v3.2.0`, redesigned with [shadcn/ui](https://ui.shadcn.com/). One room, multiple participants, one shared cursor: watch a remote browser together, hand off control, chat, react, and share files.

The streaming backend is Neko's Go server and browser runtime, not a JavaScript imitation. The redesign replaces the client shell and feature surfaces while keeping the upstream REST/WebSocket/WebRTC core, permissions, input overlay, plugins, and locales.

## What is here

- **Workspace UI** — navigation rail, session header, immersive screen, compact control dock, and a collapsible activity panel for chat, files, people, and settings.
- **Real room features** — control request/handoff/lock, administrator permissions, clipboard, resolution, fullscreen/PiP, emotes, microphone sharing, chat, and file transfer.
- **Light/dark themes** — semantic tokens, persisted theme choice, keyboard-accessible Radix/shadcn primitives, responsive mobile sheet.
- **Container packaging** — multi-stage build of the redesigned client and pinned Go server on top of the upstream Firefox runtime image.

## Build the client

Requires Node.js 22.12+ and a running Neko v3 server for room functionality.

```bash
npm ci
npm run build          # production client bundle in client/dist
NEKO_URL=http://localhost:8080 npm run dev  # proxy to an existing server
```

## Run the real room

### Docker Compose

```bash
cp .env.example .env
# Edit .env: set NEKO_PUBLIC_IP and both passwords.
docker compose up --build -d
```

Open http://localhost:8080 on the Docker host. Port 8080 binds to loopback by default; use the HTTPS profile below for remote access. Sign in with any display name and the user or admin password from `.env`.

Important deployment settings:

- `NEKO_PUBLIC_IP` must be an IP address reachable by viewers. For remote access, use the host's public/LAN IP, not `127.0.0.1`.
- TCP `8080` serves the app and API. UDP `52000-52100` carries WebRTC media and must be allowed through firewalls/security groups.
- Put the app behind HTTPS for production. Clipboard, microphone, and secure-context browser APIs require it.
- Passwords are required; the compose file refuses to start with empty values. Do not commit `.env`.
- File transfer is disabled by default. Set `NEKO_FILETRANSFER_ENABLED=true` only if you want a shared upload/download directory.

The container reuses `ghcr.io/m1k1o/neko/firefox:3.2.0` for the virtual desktop and replaces its web client and server binary with this repository's build. See `Dockerfile` for overridable Node/Go/base image arguments.

### Frontend against an existing Neko server

```bash
NEKO_URL=http://localhost:8080 npm run dev
```

Vite proxies `/api`, including WebSockets, to `NEKO_URL`. The browser talks only to the same origin. For a separate static deployment, serve `client/dist` and proxy `/api` to the Neko server yourself.

## Verify

```bash
npm run check          # format, lint, import cycles, unit tests, production build
npm run test:browser   # Playwright workspace tests at desktop and mobile sizes
```

Browser tests exercise the sign-in and offline flows with API responses stubbed; they do not verify streaming. Install a browser first if needed:

```bash
npx playwright install chromium
```

The upstream two-user live-server smoke test is retained as `client/e2e.mjs` and updated for the new selectors:

```bash
NEKO_URL=http://localhost:8080/ \
NEKO_ADMIN_PASSWORD=... NEKO_USER_PASSWORD=... \
npm run test:e2e --workspace=screen-2-screen-client
```

That test needs a running Neko desktop and, for its remote-typing step, a KDE/X session. It is not part of the browser suite.

A ready-to-enable CI workflow is provided at `docs/ci.example.yml` (client checks, browser tests, and a container image build). Copy it to `.github/workflows/ci.yml` in a checkout whose GitHub connection has workflow permission.

## Architecture

```text
React workspace / shadcn-ui primitives
        |
existing GUI stores, actions, plugins
        |
upstream framework-free core (@m1k1o/neko)
 REST / WebSocket / WebRTC + binary input
        |
pinned Neko Go server
        |
upstream Firefox + X11 runtime
```

The JavaScript client connects to the Neko API and streams over WebRTC. The Go server and desktop runtime remain upstream-based.

More detail: `docs/REBUILD_PLAN.md`, `docs/PROVENANCE.md`, `client/README.md`, and `client/core/README.md`.

## Security and scope

This is a single-room application, not a multi-room SaaS. Anyone with the room password can join; administrators can lock the room, lock controls, mute, kick, and hand off control. The remote browser is a shared desktop, not a per-user sandbox. Treat credentials, stream keys, clipboard contents, and uploaded files as shared room data. Upstream security guidance is retained in `SECURITY.md`.

## License

Apache-2.0. Upstream Neko code and copyright headers are preserved; see `LICENSE` and `docs/PROVENANCE.md`. shadcn/ui primitives are MIT (`licenses/shadcn-ui.txt`); bundled Inter/Manrope fonts are SIL OFL (`licenses/fonts/`).

### HTTPS on an Oracle Cloud VM (or other Docker host)

For a public deployment, serve the frontend and Neko API together from the VM. This avoids cross-origin cookies and ensures the API and WebSocket share the same HTTPS origin. The optional Caddy profile provisions TLS for a domain with a public DNS record; Vercel is not needed for this setup.

1. Create a VM with Docker and Docker Compose. Verify the selected image/architecture is supported by `ghcr.io/m1k1o/neko/firefox:3.2.0`. Point a domain's DNS A record to the VM's public IPv4 address.
2. In Oracle's network security rules **and** the VM firewall, allow inbound TCP 80 and 443 and UDP 52000–52100. Restrict SSH to trusted addresses. Do not expose TCP 8080 publicly when using the HTTPS profile.
3. Clone this repository and check out the desired release/branch. Copy `.env.example` to `.env` and set `NEKO_PUBLIC_IP` to the VM's public IP, `NEKO_DOMAIN` to the DNS name, `NEKO_HTTP_BIND=127.0.0.1`, and strong distinct user/admin passwords. Keep `.env` private. Reduce `NEKO_SCREEN` if the VM is resource-constrained.
4. Start with `docker compose --profile https up --build -d`. Visit `https://YOUR_DOMAIN` after DNS resolves and Caddy obtains a certificate. If it fails, inspect `docker compose logs caddy neko` without sharing passwords or private information.
5. Join using the user password and test with a second browser/device. Verify chat, input handoff, and video/audio. If the UI loads but video does not, check the public IP, UDP rules and host firewall. HTTPS must work before testing microphone or clipboard permissions.

The Firefox runtime and this application's server need a persistent VM and are not Vercel serverless functions. For operational security, keep the VM and images updated, protect the admin password, back up the Caddy volumes if needed, and review Oracle costs and free-tier limits. This is one shared room, not a multi-tenant service. These deployment steps have not been validated against an Oracle VM in this environment.

### Optional AI assistant

The HTTPS deployment can also provide a private-per-browser assistant panel. Set `ASSISTANT_PROVIDER=openai` (the default) for an OpenAI-compatible chat-completions API, or `ASSISTANT_PROVIDER=anthropic` for the Anthropic Messages API. Set `ASSISTANT_API_URL` to the full HTTPS endpoint (for example `https://api.anthropic.com/v1/messages` for Anthropic), `ASSISTANT_MODEL` to a model supported by that provider, and `ASSISTANT_API_KEY` in the server's `.env`, then restart with `docker compose --profile https up --build -d`. These settings belong on the server only; never put a key in Vercel client variables or source code. If unset, the assistant reports that it is not configured. Providers with different API formats require an adapter; a key alone does not identify a provider or model. A self-hosted provider needs a secure HTTPS endpoint reachable from the assistant container.

Only authenticated room members can use the assistant. The service limits requests to five per Neko session per minute, alongside a global limit of 20 per minute and three concurrent requests. These are in-memory safeguards, not per-person billing controls: new sessions and service restarts reset limits. Any room member can consume the configured provider's quota, so set spending limits with the provider and share room credentials carefully. The assistant sends only the conversation entered in its panel to that provider, including recent messages as context; it does not automatically send the shared screen or room chat. Conversations remain in the current browser session, are cleared on logout, and are not shared with other room members. The external provider's retention and privacy policies still apply. AI answers can be wrong; avoid sending secrets or sensitive data.

The assistant is served by a separate Node service through the HTTPS profile; it is not available from the static Vercel deployment or from Neko's port 8080 alone. Its tests use a fake provider (`npm run check:assistant`); a real provider and Neko deployment must be configured to verify the complete flow.

#### Reviewed screen actions

To get a cursor or keyboard suggestion, check **Send one screenshot** in the Assistant panel and send a request. Review the captured frame and explicitly choose **Send screenshot** before it leaves the browser. This sends a single frame of the shared screen to the configured provider, which must support image input for its configured model. The screen may contain passwords or other private information: inspect it before sending. No screenshot is sent on ordinary assistant messages.

The assistant can propose one mouse move, left-click, limited key press, or short printable-ASCII text action at a time. The proposal includes a screenshot and, for pointer actions, a marker. The user must check the current screen and click **Approve and perform** for each action; nothing runs automatically. It only works while that user holds room control, the input connection is open, and the screenshot is under one minute old. The remote screen can change even within that minute, and input delivery or model coordinates may be wrong, so review carefully and verify the result. Unsupported or malformed suggestions cannot execute. This feature has not yet been tested against a live room or a real vision model.
