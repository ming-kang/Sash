# Sash

> A lightweight command-line companion and web dashboard for a rule-based network core.

Sash is a **network toolbox for developers, learning, and research**. It installs, runs, and maintains a rule-based network core on your machine: local HTTP/SOCKS endpoints, rule-driven traffic routing, remote profile management, and live traffic inspection through a built-in web dashboard.

## Features

- **Background supervisor** — one Sash process per data folder on port `19090`, managing the Core lifecycle, recovery and reverse proxying
- **Zero-download web dashboard** — built-in Vue 3 dashboard bundled with the package at `http://127.0.0.1:19090/ui/`
- **Save and reload** — selected profile changes reload a healthy Core in place; proxy port, LAN access and effective TUN changes wait for an explicit Apply
- **Desktop integration** — system proxy with snapshot and conditional restore (Windows, macOS, GNOME and KDE Plasma), plus start at login (`sash auto`)
- **TUN Mode** — one administrator approval lets the managed Core run its TUN interface (`sash tun`) with fail-closed protection; the helper only lends privilege and works with any Core version
- **Verified updates** — integrity-checked Core downloads with rollback (`sash update`); `sash upgrade` installs a new Sash through npm and restarts it
- **Diagnostics** — `sash doctor [--json]` checks installation, state, ports and desktop/TUN integration, with repair advice
- **Credential hygiene** — child processes run with scrubbed environments; loopback traffic never traverses proxy dispatchers

## Requirements

- Node.js **24 or newer**
- Windows 10+, macOS, or Linux — **x64** and **arm64**

System proxy supports Windows, macOS, and Linux (GNOME and KDE Plasma); other Linux desktops and headless sessions report it as unsupported. Login startup (`sash auto`) and TUN Mode (`sash tun`) support Windows, macOS, and Linux.

## Install

```sh
npm install -g @astralyn/sash
sash --help
```

From a source checkout instead:

```sh
npm ci
npm run build
npm link
sash --help
```

`npm link` installs the locally built checkout. Remove it with `npm unlink -g @astralyn/sash` when finished.

## Quick Start

```sh
sash start                 # downloads Core if needed, launches Sash and Core
sash web                   # open the web dashboard
sash status                # runtime state, endpoints, and proxy status
sash stop                  # restores prior proxy state, stops Core and Sash
```

The dashboard also works while Core is stopped: edits are saved first, then **Apply configuration** (or `sash restart`) restarts Core with them. See the [User & Operations Guide](./docs/usage.md) for all commands, updates and troubleshooting, and [Automatic Startup](./docs/autostart.md) for `sash auto on`.

## Documentation

- [**User & Operations Guide**](./docs/usage.md) — CLI command reference, configuration, updates and troubleshooting.
- [**Automatic Startup**](./docs/autostart.md) — login startup, registration state and diagnostics.
- [**Backend Architecture**](./docs/backend.md) — background process, local API, lifecycle and safety invariants.
- [**Frontend Architecture**](./docs/frontend.md) — Vue 3 dashboard, shared state, API contracts and streaming.
- **Bundled third-party licenses** — generated into the npm package at build time: `dist/*.LICENSE.md` for the runtime entries and `dist/ui/licenses/` plus in-bundle license comments for the dashboard; Core licensing is release-specific.
