# DeskConn Web

Browser client for [DeskConn](https://github.com/xconnio/deskconn).
Access your computers, open terminals, manage files, and use remote apps from a
browser.

Use the hosted app at [web.deskconn.com](https://web.deskconn.com), or connect it
to your own DeskConn deployment.

## Capabilities

- **Terminals:** open interactive shells on your machines.
- **Files:** browse, upload, download, and edit remote files.
- **Apps:** launch machine applications and manifest-based interfaces.
- **Access management:** manage machine sharing and invitations.
- **Direct connections:** automatically attempt a peer-to-peer upgrade while the
  routed connection makes the machine available immediately.

## How it connects

Built with Vue, TypeScript, and [XConn](https://github.com/xconnio/xconn), the app
uses browser networking and a shared Rust/WASM protocol engine.

```mermaid
flowchart LR
    B["Browser"]
    H["DeskConn Hub<br/>Relay router"]
    D["Machine daemon"]

    B <-->|"Routed connection"| H
    H <--> D
    B <-->|"Automatic direct upgrade"| D
```

The routed path uses WebTransport; direct connections use WebRTC, negotiated over the
routed session with XConn's managed signaling (`io.xconn.peer.*` in the machine's realm).
The routed session stays open throughout:

- New operations use the direct session while there is one, and the routed one otherwise:
  before it's negotiated, after it's lost, and on machines that don't advertise it.
- A call or stream stays on the session it started on, encrypted with that session's keys.
  If that session is lost it fails; it is never sent again on the other.
- Subscriptions are made on the routed session and last as long as it does.
- The desktop disconnects only when neither session reaches the machine.

A browser with WebTransport support is required. For local certificates and
self-hosting configuration, see [deployment](docs/deployment.md).

## Local development

Use Node.js 22.22.2+, 24.15.0+, or 26+ within the supported ranges in
[package.json](package.json).

```sh
npm ci
cp .env.example .env.local
npm run dev
```

Configure `.env.local` for your DeskConn Hub. A working account deployment also
needs [DeskConn Management](https://github.com/xconnio/deskconn-management), its
database, and the registration identity configured by that deployment. Attach a
machine with DeskConn to use its tools.

The default connection settings target a local Hub. See the
[configuration guide](docs/deployment.md#configuration) for each setting.

XConn is installed from npm with its compiled WASM. Normal app builds require
neither a Rust toolchain nor a sibling XConn checkout.

## Build and checks

```sh
npm run type-check
npm run build
npm run preview
```

`build` includes type checking and writes the production app to `dist/`.
`preview` serves that build locally; it is not a production deployment server.

Use `npx eslint .` for a read-only lint check. `npm run lint` applies fixes.
See [testing](docs/testing.md) for browser transport and backend interoperability
tests, and [deployment](docs/deployment.md) for Docker and runtime configuration.
