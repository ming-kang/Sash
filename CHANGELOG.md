# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- On Windows, `sash logs --follow` no longer skips the start of a rotated log when two distinct file IDs round to the same JavaScript number.

## [0.7.9] - 2026-12-16

### Changed

- The Core release packaged for offline installs is now v1.19.35.

### Fixed

- The dashboard and `sash update --check` no longer offer an older Core as an update (for example `v1.19.35 → v1.19.34`), and `sash update` no longer downgrades Core to it. This happened when the GitHub release API was rate-limited or unreachable and Sash fell back to the Core release recorded in its package. That release is now used only when no Core is installed, when you request it by tag, or when it is newer than the installed Core. Otherwise the check reports the GitHub error.

## [0.7.8] - 2026-12-12

### Fixed

- Stopping or restarting Core on a heavily loaded Windows machine no longer fails with "Core process is still running after termination attempt": Sash now recognizes a Core it launched by its own process handle instead of a PowerShell lookup that could time out. A daemon that misses its startup deadline is cleaned up the same way.
- Windows process identity lookups now allow up to 20 seconds, so a slow PowerShell launch no longer makes a stale daemon record report as unhealthy or keep a stale state lock from being reclaimed.
- Windows termination goes straight to a forced `taskkill`: the windowless Core and daemon processes can never honor a graceful request, so stopping no longer waits on a request that always fails and checks process identity only once.

## [0.7.7] - 2026-12-09

### Added

- `sash logs --json` emits a structured snapshot with the selected source, file path and log lines; `sash web --json` emits the dashboard URL without opening a browser.

### Changed

- Reduced package footprint and startup latency across the CLI, daemon, profile worker, and web dashboard: CLI commands load lazily from minified bundles, daemon routing runs directly on `node:http` with compressed and ETag-validated static asset caching, Core and daemon startup probes ramp faster without blocking retries, and the dashboard subsets its brand font, lazy-loads inactive locales and drag-sorting, and reduces render overhead on large rule, proxy, connection, and log views.

### Fixed

- Concurrent dashboard status requests no longer clear subscription URLs from authenticated responses or event streams, in-flight status snapshots are recomputed after state or runtime changes, and encoded dot-segment Core gateway paths are normalized before routing and mutation checks.
- Executables installed or removed while the daemon is running are detected again; static assets honor `Accept-Encoding` quality values, use encoding-specific ETags, and keep fingerprinted HTML responses uncached.
- Dashboard locale loading now handles rapid switching and failed language chunks without unhandled errors or a mismatched document language. Returning to Overview refreshes dynamic resources immediately, unrelated focus changes no longer dismiss tooltips, same-length connection route changes render correctly, and paused empty logs keep the correct status text.
- PowerShell completion now includes TUN commands and the `logs`/`web` JSON flags.

## [0.7.6] - 2026-12-02

### Fixed

- Subscription downloads now identify as a current Clash Verge release (`clash-verge/v2.5.10; mihomo; sash`) instead of a plain Clash Meta client: v2board-style subscription gateways gate hysteria2 and anytls nodes behind a recognized clash-verge version and silently replaced them with a placeholder entry, so affected subscriptions now arrive with their full node list.

## [0.7.5] - 2026-11-27

### Fixed

- Windows system proxy recovery no longer mistakes WinINet's retained inactive PAC URLs, DIRECT-bit drift, or per-field transition states for outside modification, preventing false `modified outside Sash` rollback failures.
- Named RAS/VPN connection entries no longer affect Windows system-proxy recovery; Sash owns only the LAN connection blobs it manages.

## [0.7.4] - 2026-11-26

### Changed

- A failed **Apply configuration** or `sash restart` now brings Core back on the configuration it was running, for proxy-port and LAN-access changes as well as TUN; the saved changes stay pending instead of leaving Core stopped.
- `sash tun --json` now prints `{desired, applied, pending, helper}`: `helper` replaces `privilege` and reports an unsupported platform as `{"state": "unsupported"}` instead of a separate `supported` flag. Status carries the applied TUN settings in `configuration.appliedSettings.tun` and the canonical saved/applied/pending TUN state in `configuration.tunApply`, which the CLI, doctor and dashboard read through `tunApplyState`.

### Fixed

- `sash tun` now points at `sash restart` when advanced TUN settings are saved but not applied, not only when the enable switch differs.
- Reject `sash proxy on` up front on systems without a supported desktop instead of persisting the preference and failing every later apply, which used to block TUN helper uninstall until a manual `sash proxy off`.
- Fail empty proxy groups closed in every mode, not only with TUN: provider-backed groups no longer fall back to direct traffic through the mixed port during Core restarts, when the cached group selection would otherwise pin the direct fallback for ten seconds after proxies finish loading.
- Close the fail-open window after a TUN Core crash on Linux: `sash tun helper install` now also installs a root-owned guard that blackholes traffic in the tunnel's routing table until the Core rebuilds it, instead of falling through to the physical default route, and configures systemd-resolved as root so fake-ip capture no longer depends on polkit admitting the unprivileged Core. Run `sash tun helper install` again after upgrading.
- Close the fail-open window after a TUN Core crash on macOS: the helper install now anchors a pf kill switch that blocks direct outbound traffic on physical interfaces while still permitting the setuid-root Core, LAN, link-local and multicast traffic; `sash stop` or switching TUN off lifts it again, and `sash doctor` reports the anchor state. Run `sash tun helper install` again after upgrading.
- Hold the Windows TUN kill switch in the helper service instead of the Core process: static WFP filters survive a Core crash and cover the whole recovery window, permitting the Core binary, the tunnel interface, LAN and ICMPv6 neighbor discovery while blocking everything else. Reinstall the helper when prompted after upgrading.

## [0.7.3] - 2026-11-25

### Changed

- Dashboard Apply and reload guidance now names the pending profile, proxy-port, LAN or TUN changes and distinguishes in-place reloads from connection-dropping restarts; the Core control reads “Restart and apply” when a restart is expected.
- CLI help and user documentation now describe TUN Mode among the changes that wait for explicit Apply.

### Fixed

- The TUN dialog now reports advanced TUN settings waiting for Apply instead of tracking only the TUN enable switch.
- Raise connection chain tag contrast in light and dark themes.

## [0.7.2] - 2026-11-25

### Fixed

- Installing the Windows TUN helper no longer fails hard when the GitHub API is unavailable or rate-limited: the download falls back to the release's direct URL, verified against the helper SHA-256 digests embedded in the npm package at build time.
- Editing advanced TUN settings while TUN is disabled no longer reports a required restart or blocks in-place configuration reloads, since those fields do not reach the running configuration.
- Ignore an invalid `SASH_TUN_HELPER_AUTH` value instead of letting it override the remembered Linux elevation preference.
- Keep the saved TUN preference when configuration validation or a geodata download fails during Apply; the preference rolls back only when the TUN Core itself fails to start.
- A failed Core download or verification during first install no longer disables the saved TUN preference; rollback happens only when the verified Core cannot start TUN.
- Restore system DNS capture on macOS TUN: generated configurations once again default `tun.dns-mode` to `native` unless the profile pins it, so resolvers pointing at LAN or router addresses no longer bypass fake-ip and leak DNS to the local network.
- Show Core uptime as HH:MM:SS in the dashboard instead of the ambiguous DD:HH:MM, which read as seconds but only advanced once per minute.

## [0.7.1] - 2026-11-25

### Changed

- Generate third-party license notices at build time instead of shipping a hand-maintained `THIRD_PARTY_NOTICES.md`: backend entries embed `dist/*.LICENSE.md`, and the dashboard ships per-package license texts under `dist/ui/licenses/` (including the LXGW WenKai Lite OFL) with upstream license comments preserved inside the bundled assets.
- Redesign the TUN helper so it only lends privilege to the Core Sash already manages: it works with any Core version, and `sash update` no longer needs a reinstall on Windows. Windows installs a small `SashTun` service that starts and stops Core as LocalSystem; macOS makes the Core setuid root; Linux grants it `cap_net_admin,cap_net_bind_service` through pkexec. Run `sash tun helper install` once after upgrading — it replaces the 0.7.0 helper service, LaunchDaemon or systemd unit.
- Stop shipping executables in the npm package. The Windows TUN helper is downloaded from the GitHub Release matching the installed Sash and verified against GitHub's SHA-256 digest; macOS and Linux need no download.
- Reach a TUN Core through its ordinary controller, so routing-mode switches, profile reloads and the dashboard behave exactly as without TUN.
- Report the helper as ready, not installed, needing reinstall (with the reason: another data folder, an older protocol, a stopped service) or unknown in `sash tun helper status`, `sash doctor` and the TUN dialog.
- On macOS and Linux a Core update replaces the authorized Core file; run `sash tun helper install` again afterwards.

### Removed

- Remove the release-paired TUN Core, helper/Core digest pairing, the helper's configuration whitelist and controller proxy, and its network journal.

### Fixed

- Restart Core automatically after an unexpected exit, with bounded retries and a crash-loop pause, instead of leaving TUN and proxied traffic fail-open until a manual `sash restart`.
- Generate an explicit `GLOBAL` selector that defaults to the profile's primary `MATCH` group, so global mode no longer silently behaves like direct mode while still allowing node and group selection.
- Fail empty proxy groups closed with `empty-fallback: REJECT` while TUN is enabled, blocking the startup window in which provider-backed groups otherwise fall back to direct traffic before proxies finish loading.
- Preserve the Linux `SASH_TUN_HELPER_AUTH` choice across daemon restarts after a successful helper operation, and forward the CLI's choice to an already running daemon; use `SASH_TUN_HELPER_AUTH=pkexec` once to return to interactive pkexec.
- Keep CLI recovery advice synchronized with daemon errors through structured presentation metadata instead of matching error text, and restore the intended system-proxy and autostart guidance in `sash doctor`.
- Deduplicate dashboard profile refreshes, catch up when state changes during a fetch, and discard profile responses from a previous daemon process.
- Reject malformed profile field types and invalid settings revision or port values with HTTP 400 at the local API boundary instead of passing them through handler fallbacks.
- Restore Linux system proxy settings key-by-key, preserving externally modified keys while recovering Sash-owned settings after partial applies or interrupted restores; legacy interrupted-restore journals remain supported.
- Apply the standard localhost bypass list when enabling the system proxy on Linux, matching Windows and macOS; previously an unset bypass proxied local traffic through Sash.
- Re-apply the complete Sash-owned TUN and DNS policy after generation plugins, so enabled TUN sessions cannot lose managed fields or required DNS settings during final config generation.

## [0.7.0] - 2026-11-24

### Added

- Introduce TUN Mode with shared configuration, live status and privileged-helper support. TUN stays off by default; enabling it requires an administrator-approved platform helper and an explicit configuration Apply.
- Restrict privileged helper configurations to supported Mihomo fields and require verified Core binaries in a directory separate from runtime files.
- On macOS, inject `tun.dns-mode: native` so the Core registers session-scoped DNS with configd instead of rewriting persistent service DNS.
- Build available TUN helpers for macOS, Linux, and Windows on x64 and arm64, record their SHA-256 digests in the release manifest, and smoke-test the packaged host executable in CI.
- Ship the privileged TUN helpers as Go-compiled binaries for all six targets (~8 MB each, replacing ~110 MB Bun-compiled executables); the TypeScript helper implementation and the Bun build path are removed.
- Linux TUN support through a root-owned systemd `sash-helper.service`. An administrator installs the Go helper and SHA-256-verified Core together under `/usr/local/lib/sash`; the control socket authorizes the installing user.
- System proxy on Linux desktops: GNOME sessions manage `org.gnome.system.proxy` through gsettings and KDE Plasma sessions manage kioslaverc through kreadconfig/kwriteconfig5|6, with the same journal-based apply/restore as Windows; other desktops and headless sessions report unsupported.
- Start at login on Linux through an XDG `~/.config/autostart/sash.desktop` entry managed by `sash auto` and the WebUI toggle.
- macOS TUN support via a LaunchDaemon privileged helper (Go single executable in `/Library/Application Support/Sash`, installed once through an administrator-authorized osascript step; Core copy SHA-256-verified, utun routes and DNS restored on Core exit, unix socket restricted to the installing uid).
- macOS system proxy integration: per-active-service `networksetup` HTTP/HTTPS/SOCKS proxy and PAC URL control with snapshot/restore, so system proxy mode and `sash` proxy toggling now work on macOS.
- macOS start-at-login via a `~/Library/LaunchAgents` LaunchAgent, wired into `sash auto` and the `/sash/autostart` API.
- Windows TUN support through a LocalSystem helper service managed natively by the Service Control Manager. Administrator-approved installation pairs the Go helper with a verified Core, and the service authenticates the installing user over a local named pipe.

### Changed

- Rework the overview's network controls: system proxy, TUN mode and LAN access are three switch rows; the TUN label opens a dialog describing the helper status and offering the install action.
- The TUN dialog is now the TUN Mode settings menu: stack, auto-route and strict-route controls plus an advanced section for DNS hijack addresses, excluded CIDRs and the interface name (clear it to let the Core choose).
- Merge profile `tun:` content key-by-key instead of discarding it: unmanaged keys (mtu, udp-timeout, route-address, include/exclude filters, ...) pass through, Sash settings own enable/stack/auto-route/auto-detect-interface/strict-route/device, and dns-hijack/route-exclude-address merge as profile ∪ settings; overridden profile keys are logged as warnings.
- Translate the TUN settings menu title in the Chinese UI ("TUN 模式"); the technical labels stay in English by design.
- A profile that disables `dns` or declares `tun` listeners no longer fails to render when TUN is enabled; the daemon fixes Core DNS and drops the listeners with a warning instead.
- Accept more Mihomo fields in the privileged helper whitelist: additional `tun` tuning and routing keys, `sniffer`, top-level `udp`, `dns.fake-ip-ttl`, the `anytls` proxy type and `dialer-proxy`, http/file proxy providers with health checks, and provider/group `expected-status`, `filter` and `proxy` fields. Relative provider paths starting with `./` are accepted.

### Fixed

- Reject a non-string `tun.dns-mode` on macOS instead of silently rewriting it to `native`.
- Log macOS TUN session recovery (pid and interface) to the helper's error log.
- Fix Windows TUN cleanup when Core has exited but Windows still has an open process handle. Report helper disconnects promptly after a service crash, replace the previous service registration on reinstall, and preserve an unrecovered network journal during uninstall.
- Resolve the Windows ProgramData folder through the OS known-folder API instead of the environment, and keep the helper service's stderr in `sash-helper.err.log` under the protected work directory.
- Accept the target platform as the first `npm run build:helper` argument (for example `npm run build:helper -- linux x64`), matching the documented usage.
- Stop warning on every network journal snapshot when the kernel has no IPv6 support or no IPv6 routing table for the TUN session; the family is treated as empty. `ip` stderr is now included in helper command errors, so missing-table and unsupported-family detection actually applies.
- Keep the privileged Core controller private while supporting live routing-mode switches, profile reloads, and supervised restarts in TUN mode. The helper validates configuration changes and blocks raw configuration loads and Core upgrades.
- Restore the TUN session automatically after the privileged helper restarts: the daemon detects the lost privileged Core and re-applies the saved TUN configuration once the platform service manager brings the helper back, instead of silently falling back to direct traffic until the next `sash restart`.
- Fix profile operations (`sash profile add`, refresh, render) failing on a source checkout with `Cannot find package 'tsx'`: the profile worker now resolves the tsx loader by absolute path instead of relying on the daemon's working directory.
- Sweep stale `.api-*` controller directories when the TUN helper starts on Linux and macOS, matching the Windows helper.
- Reap the empty helper parent directory on uninstall: `C:\ProgramData\Sash` on Windows and the `/var/lib/sash-helper` work tree on Linux.
- Surface the field-level validation reason in `PATCH /sash/settings` errors (for example `tun.device: Use utunN on macOS`) instead of a bare `Invalid settings patch`.
- Report the installed helper version and paired-Core status in `sash tun helper status` and the TUN status payload, and keep the WebUI's TUN state in sync with out-of-band helper changes through the daemon event feed instead of per-mount polling.
- Hint at `GITHUB_TOKEN` when `build:release` hits the GitHub API rate limit.
- Start the daemon again after a reboot recycles the recorded `sashd.pid`, `sashd.lock` or contender pid for an unrelated process (e.g. Windows reusing it for a browser): pid records and state-lock contenders now carry the owning executable, and a live pid whose image does not match is treated as gone — legacy records without one fall back to an image-name check so a foreign process still loses while a real daemon under a different Node install survives.
- Authenticate TUN controller traffic through the local helper connection instead of issuing a second bearer token.
- Apply TUN when the privileged Core is ready, without probing system routes or DNS. Core startup failures still roll back.
- Install the TUN helper and its release-paired Core together with administrator consent. TUN no longer imports Core archives, reads consent receipts, or syncs the ordinary-mode Core.
- Anchor privileged Core updates to digests embedded in the helper or recorded during administrator-approved installation. Replacing the helper or using another Core requires administrator consent again.
- Recover recorded TUN network state before serving helper IPC requests; refuse service if recovery fails.
- Harden the Linux helper: stage and re-hash the helper and paired Core during authorized installation, use a root-owned control socket and kernel peer credentials, stop processes only within the service, and uninstall only manifest-recorded files.
- Bound Linux crash recovery to the recorded Core and device, and reclaim routes through the verified non-persistent TUN link rather than deleting routes individually. Keep the journal if a route with a recorded destination remains or cleanup cannot be verified.
- Restore only changed GNOME proxy keys and report restore failures. On KDE, restore recorded values and remove keys that did not previously exist.
- Apply the helper's configuration transform on hot reloads too, so `tun.dns-mode` is never dropped mid-session; only `native`, `hijack` and `disabled` are accepted (the paired Core's sing-tun values).
- Key the macOS system-proxy snapshot by persistent service UUID and restore per journal service — including offline ones — comparing each recorded field so Sash's own partial writes roll back cleanly while services modified outside Sash or removed are skipped and reported; a vanished UUID never falls back to a same-named service.
- Restore a failed LaunchAgent refresh to its recorded loaded/disabled state — including a persistent disabled override with no plist — refuse to change state when it cannot be determined, and report rollback failures separately.
- Rebuild the helper's run directory as a fresh root-owned directory on install (migrating installs where it belonged to the user), strip ACLs before the helper touches the socket directory, and have the daemon verify the helper socket is root-owned on every connection, not just at probe time.
- Verify Windows LAN proxy settings before reporting Apply success. Reject a conflicting registry value, use the effective-settings API only when the default LAN blob is missing or unreadable, and recheck a missing LAN blob immediately before restoring it.

## [0.6.1] - 2026-11-23

### Added

- The WebUI's Core Version row shows the installed Core version and checks for newer Core releases itself: a refresh control retries the check and reports failures inline, and when a release is available the row shows the target version with an Update button that runs the same verified install as `sash update`, so the command is no longer needed. Progress still appears in the sidebar's update indicator with its cancel control.

### Changed

- WebUI buttons are flatter and calmer: solid buttons use a flat fill with a whisper of colored shadow, hover deepens the color, active presses flat; secondary buttons carry the card shadow, and corners round slightly more.
- The WebUI accent color is now indigo instead of deep teal, and the light theme's green-tinted neutrals became cool grays; toggles use the accent color when on.
- WebUI notices and hints read better, and the login-autostart notices that the daemon reported in English are now localized: autostart status carries a reason code the dashboard translates, so "needs a global installation…" and the unsupported-platform note appear in the UI's own language. The autostart notice itself shows a round warning badge beside its message.
- The WebUI sidebar centers its brand and, under a CJK locale, its navigation items; Latin locales keep a left-aligned icon column so the icons stay in line. The overview's empty profile row offers a dashed-underline "Select profile" link instead of a solid button.

### Removed

- A `ui` folder inside the Sash data folder no longer replaces the dashboard bundled with the installed package. A copy left there could keep an older dashboard on screen after upgrading, such as one that still waited for the authorization step removed in 0.6.0. Sash now ignores that folder, and it can be deleted.

### Fixed

- Screen readers again announce a WebUI control's visible text, such as "Apply configuration" or the active profile's name, instead of its hover hint; a hint now names only controls that show no text, such as icon buttons. Hints whose text changes, such as the Core state and PID, show their current text instead of the text from when the page loaded.

## [0.6.0] - 2026-11-23

### Changed

- Opening the WebUI no longer takes an authorization step per tab. `sash web` opens the plain dashboard address, and any tab, bookmark or reload of it works directly, including after browser and Sash restarts. Sash accepts control requests from pages it serves itself, identified by the browser-enforced `Origin` and `Sec-Fetch-Site` headers, and refuses other origins, including web apps on other loopback ports. This replaces the 90-second handoff file, browser sessions and `state/web-sessions.json`; the `/sash/web/bootstrap` and `/sash/web/session` routes are removed, and leftover handoff pages in `temp/` are cleaned up after 24 hours. Every account on the computer can now open the dashboard; the CLI still authenticates with the daemon secret. While Sash is stopped the dashboard shows how to start it and reconnects on its own.
- WebUI hints use one styled tooltip, shown after a short hover delay and kept as the accessible name, instead of native browser titles. In-progress labels shimmer, and Rules, Connections and Profiles show skeleton placeholders while loading. With a mouse, profile-card and connection actions appear on hover or keyboard focus. Long hosts and rule payloads are shortened in the middle so their distinguishing ending stays visible, and dark-theme borders are lighter hairlines.
- Internal cleanup across the daemon, CLI and WebUI: implementation narration comments were replaced by names, types, extracted helpers and tests. The daemon's public health response now names its per-boot identity field `bootId` instead of `token`; the persisted daemon record format is unchanged.

## [0.5.4] - 2026-11-21

### Changed

- The test suite now runs on Vitest instead of the Node test runner and a custom orchestration script. Tests keep their colocated `*.test.ts` layout, the temporary `SASH_HOME` isolation, and Windows concurrency limits; `npm test` covers both the daemon and the WebUI, and `npm run test:watch` adds watch mode.
- The `dist` bundles are built by tsdown instead of a hand-written Vite SSR orchestration script. The emitted layout is unchanged: six self-contained entries, shebang launchers that enable the V8 compile cache, per-entry license notices, and a build-time whitelist that fails if an unlisted dependency is bundled.
- The daemon's HTTP routing now runs on Fastify instead of a hand-written URLPattern dispatcher, and request-body validation uses Zod schemas defined in `src/api-schemas.ts`. Wire behavior is unchanged: loopback and request-target checks still run before routing, SSE/Web UI/Core proxying keep their custom implementations, and error envelopes, `Allow` ordering, body limits and authentication ordering are preserved.
- The WebUI now uses vue-router, Pinia and vue-i18n instead of hand-written hash routing, a shared reactive store and a dictionary walker. Route components still load lazily with their loading/error shell, `navigate`/`currentRoute`/`store`/`t` keep their existing signatures for callers, and the visible behavior — hash URLs, unknown-route fallback, locale persistence — is unchanged.
- Core-specific behavior now sits behind a `CoreEngine` interface in `src/engine/`. The supervisor, runtime lifecycle, Core control service and daemon handlers ask the engine for launch arguments, generated-config rendering, binary validation, controller clients and geodata policy instead of importing Mihomo modules directly; `mihomoEngine` is the default implementation and `DaemonDeps.engine` allows tests to inject a stub.

### Added

- JavaScript plugins can rewrite the generated Core configuration. Any `*.js` file placed under `plugins/` inside `SASH_HOME` is evaluated in a `node:vm` context with no host globals (no `require`, `process` or `fetch`; `node:vm` is not a hard security boundary — plugins are trusted, first-party code). A plugin exports `{ name, onGenerate(config, context) }` and either returns a replacement document or mutates the clone it is given. Hooks run in sorted-file order on every start/apply/reconcile/update path, receive a deep-frozen `{ settings, profile, source }` snapshot where `settings` holds only public fields (secrets are never exposed), and failures or timeouts are logged and skipped so a bad plugin can never break Core startup.

### Fixed

- Core gateway proxying reports upstream failures on the raw response after the reply is hijacked instead of relying on the Fastify error handler.
- A failed restore write during Core configuration reload no longer masks the Core's refusal or silently leaves the rejected configuration on disk.
- A Core that exits during the startup health window no longer leaves a stale child handle behind.

## [0.5.3] - 2026-11-06

### Fixed

- Core updates no longer fail because a profile was renamed or reordered during preparation. A running update preserves the applied configuration and leaves saved profile or listener edits pending; a stopped update rejects only changes to the configuration it prepared. Runtime replacement still invalidates an in-flight candidate.

### Changed

- CLI status queries, disconnected observations and SSE snapshots share one output projection. Installation facts are sampled once, online profile knowledge comes from Sash, and the existing JSON fields, unknown values and exit meanings are unchanged.
- Profile inspection returns a small summary instead of sending the parsed document back from the worker. Geodata mirror variants are rewritten in that worker without reapplying source limits or managed settings, and the source publisher alone allocates content revisions while preserving unchanged content and orphan-file recovery.
- Start, Apply and active-profile reconciliation share one preparation/publication flow. Core update progress has one operation owner, and the Windows system-proxy backend is limited to OS capture/apply with pure target, comparison and status functions.

### Removed

- Unused synchronous process-identity inspection, unused release URL/staged asset fields, and the unproduced executable-verification progress stage. Removed repeated internal proxy-snapshot parsing and ZIP path checks already performed by the archive reader; existing download integrity, process ownership, conditional restoration and rollback behavior remain unchanged.

## [0.5.2] - 2026-11-05

### Fixed

- Selected theme and language options keep their selected styling on hover. Preference controls and the start-at-login refresh and toggle now keep their positions when switching between Chinese and English, including on narrow cards.
- Start-at-login warnings use a readable full-width notice instead of squeezing text beside the controls. The removal action lives inside the notice, so its translated label no longer displaces the main controls.

## [0.5.1] - 2026-11-05

### Changed

- The desktop sidebar's Core section is now a card that reports what Core is doing without spelling it out: the state dot and the card edge take the tone of Running, Not responding, Starting, Stopping or Stopped, the uptime sits alone on a centered line as `DD:HH:MM` (`--:--:--` while Core is stopped), and the version line and state word are gone. A Core that outlives its controller reads as Not responding instead of Running. Core download progress gains a determinate or indeterminate bar.
- Overview's proxy port is a single row: `127.0.0.1:` with the port on a centered underline that edits in place. Enter or leaving the field saves a valid port; Esc or a bad value keeps the saved one, with the error under the row label. The separate Proxy Port setting row and its Save and Reset buttons are gone.

### Fixed

- `sash web` no longer rejects a freshly issued browser authorization when the daemon and CLI clocks differ by a few milliseconds. The CLI allows a small clock-skew margin while the daemon still enforces the one-time handoff's actual expiry.
- Core uptime now advances from a local timer without waiting for a status event or a page refresh, resets correctly across Core stops and starts, and releases its timer when the status component unmounts.

## [0.5.0] - 2026-11-05

### Changed

- Overview's Core controls now live in one status row that replaces the Uptime row: a state dot, "Running" with the uptime, and icon buttons for Reload configuration and Stop, which turns red on hover and still asks for confirmation. While Core is stopped the row offers Start Core instead. The row above the traffic chart is gone, and Core download progress and Cancel appear as their own row beneath.

### Fixed

- Restored the dark theme palette from 0.4.1; 0.4.2 had replaced it with a different set of colors.

## [0.4.2] - 2026-11-05

### Changed

- Consolidated Settings into Overview's left column alongside Core controls, traffic and runtime status. Navigation is reduced to five destinations and duplicate LAN and Core controls are removed. The `#/settings` route is gone; unknown routes open Overview.
- Simplified dashboard copy and visual hierarchy: removed page taglines, repeated mode descriptions and nonessential helper text; aligned the sidebar brand, navigation and Core status; kept reorder instructions available to assistive technology; and unified dark mode around neutral surfaces.
- Cut the remaining helper copy: the connect-page description, the reload hint, the profile hover tooltip, the "current" tag on Direct, and the Traffic heading. Preferences and the proxy port share one card of uniform rows, and the visible card titles are replaced by accessible region names. The port's Reset and Save appear only while it is edited, Enter saves and Esc resets, keyboard focus returns to the field after saving or resetting, and its error message is linked to the field only while shown.

## [0.4.1] - 2026-11-02

### Changed

- Redesigned proxy node cards as compact two-row cards of equal height. The latency sits beside the name and highlights as a retest button on hover; UDP support reads as plain text next to the protocol; the selected node is marked by an accent bar. Leading flag emoji show as region codes such as `HK`, so cards look the same in every browser. In multi-column grids long names fit on one line with the full name on hover, and on phones they wrap to two lines.
- Aligned WebUI pages to one grid. Logs and Connections headers and rows now start where other pages do, and Settings sits under its title instead of centered. The rule target column hugs the right edge so patterns get the width, and the rule count groups thousands.
- Settings gives Auto Start its own Startup section with a labelled Refresh status button, and Logs use a styled level picker instead of the browser's native one. Overview group headings now read "Manually switched groups" and "Automatically switched groups", so they no longer echo common group names such as "自动选择".
- The connect page hides navigation and Core state until a session exists, and offers a copy button for `sash web`. Connection targets show their port for domains as well as IP addresses.

### Fixed

- Proxy group cards, such as an automatic-selection group inside a selector, now show the latency and the name of the node they currently route through instead of "Untested". Testing such a card measures that node, so both cards update together.
- Off-screen node batches reserve space in proportion to their size, so the page no longer jumps while scrolling past short groups on phones.
- The Overview node count no longer includes Core's built-in outbounds such as `DIRECT` and `REJECT`, and is hidden while Core is stopped instead of reading zero.
- On phones, a wrapped connection detail no longer starts its line with a stray separator dot.

## [0.4.0] - 2026-10-30

### Changed

- Redesigned WebUI notifications to stay out of the way. The Apply prompt for saved changes now sits beside the sidebar's Core state, or above the bottom navigation on phones, and appears only while Core is running. Toasts rise from the bottom corner, show at most three at once and are no longer raised for changes already visible on the page, such as switches, outbound mode, node selection, profile order or language. The connection page no longer repeats its instructions in a banner.
- Refined dense WebUI views. Connection rows align traffic and age under sortable column headers and show the proxy chain in routing order; rules use compact two-line rows on phones; Logs lead with the time and fill the screen on phones. Proxy cards fit more columns, Settings options share equal widths, and the header keeps the primary button style for Start.

### Fixed

- The Settings page no longer flashes an installation hint in the Auto Start row while autostart is already enabled.
- The pending-configuration notice no longer covers the Overview Start button while Core is stopped, or the end of the page on phones.

## [0.3.9] - 2026-10-28

### Fixed

- Removed full-screen backdrop blur from the profile/settings editor and confirmation dialogs, so typing and drag-selection no longer re-blur the viewport on every repaint.
- Page entry now fades without a vertical translate, preventing a temporary page scrollbar from shifting the Logs view horizontally.

## [0.3.8] - 2026-10-28

### Changed

- Improved WebUI responsiveness with batched off-screen node rendering and coalesced high-frequency traffic updates. Group latency tests now publish each result as it arrives, with bounded concurrency and the same timeout/failure handling as single-node tests.
- Simplified the Sash wordmark, start-at-login control and runtime information layout. Restyled Toast and pending-configuration notifications as compact floating cards.

### Fixed

- Pending-configuration and Toast notifications no longer push page content when they appear or disappear. Latency values and UDP badges now share a consistent vertical centerline.

## [0.3.7] - 2026-10-24

### Changed

- Refined the WebUI with a quieter ink-and-teal palette, warmer neutral surfaces, softer layered card shadows, more consistent corner radii, and subtler selection and toast indicators. Overview traffic metrics and charts now have a clearer visual hierarchy. Dark mode uses softer mid-tone slate surfaces rather than near-black backgrounds.

### Fixed

- Overview traffic history now continues across browser tab and app focus changes. The traffic stream follows the Core runtime rather than page visibility, so returning to Sash no longer disconnects the stream or restarts the chart.

## [0.3.6] - 2026-10-24

### Changed

- Refined the dashboard around a quieter developer-tool layout: simplified navigation, clearer Core and profile states, consistent controls and dialogs, softer connection metadata, and more responsive desktop/mobile spacing. Removed duplicate sidebar traffic and uptime displays and redundant proxy-group controls; route changes now reset stale scroll positions.
- WebUI request authentication hashes each session token once and checks only that session's expiry instead of scanning all sessions. In-memory bootstrap grants no longer need SHA-256; persisted session hashes and release download integrity checks remain unchanged.
- Removed the icon-name snapshot test and consolidated overlapping session-persistence tests while retaining renewal and restart coverage.
- Streamlined the test suite: deleted tests that only re-derive literal constants and layout paths, dropped fixture-hygiene assertions that merely restate the test setup, and collapsed per-case table tests into single cases. Behavioral coverage is unchanged.

### Security

- Updated development dependencies to `happy-dom` 21.0.4 and `undici` 8.12.3 to resolve their published security advisories.

## [0.3.5] - 2026-09-29

### Changed

- `sash` and `sash status` show six aligned rows for runtime, proxy port, Windows system proxy, WebUI, start at login and data folder. `status --verbose` retains profile, version, download transport and path details; warnings remain visible in the summary.
- CLI help, profile lists, diagnostics, progress and command results use concise text without decorative prefixes. Help explains configuration reloads and automatic profile application. JSON output and exit meanings are unchanged.
- PowerShell completion includes `status --verbose` and `upgrade --no-restart`. Dashboard copy uses the same concepts and no longer suggests applying every selected profile manually.

### Fixed

- Interrupting a Core update no longer prints a successful cancellation after Sash refuses the cancellation request. The failure remains visible and the command retains its existing interruption exit code and JSON payload.

## [0.3.4] - 2026-09-29

### Fixed

- Concurrent recovery of an abandoned instance lock no longer removes a new owner's lock. Process termination also verifies the executable path asynchronously before signaling.
- Status responses no longer expose credentials embedded in environment proxy URLs.
- A failed Sash upgrade restores a previously running Core after rolling back the package.
- Frequent dashboard activity now persists session renewals, so active sessions survive Sash restarts beyond their original expiry.
- Responses from a replaced Core can no longer repopulate cleared dashboard resources or their errors.
- Maintenance recognizes abandoned Core staging directories left after an interrupted download.
- Enabling start at login checks that the Windows script engine can execute before publishing the registration.

### Changed

- Profile parsing and generation run in a worker thread and reuse the most recently parsed source. Online profile, settings and core config writes use asynchronous atomic publication.
- Core preflight runs outside the state mutation queue. Publication rejects superseded candidates, and stopping Core cancels a pending reload without treating cancellation as configuration rejection.
- Background start-at-login observations run at most every thirty seconds instead of on every status or download-progress event. Explicit inspections and changes remain immediate.

## [0.3.3] - 2026-09-26

### Fixed

- A Core update no longer downloads a release that is already installed. `sash update` resolved the release and downloaded it without comparing it to the installed version, so running it on the current release stopped the proxy and replaced the binary with the same bytes, and `sash update vX` on the installed tag did the same. The daemon compares the resolved release tag with the installed version first and reports `Core vX is up to date` instead; `sash update --check` and the dashboard behave as before.
- The dashboard's Core controls no longer jump left while a download runs. The progress row told its flex container to take the full width, so the container grew past the button row and left the buttons and the cancel button left-aligned in a block wider than either row. Every row of the controls now keeps the header's right edge, so the buttons stay where they are and the progress row and cancel button line up with them.

## [0.3.2] - 2026-09-26

### Fixed

- Installing or updating the Core on a processor without AVX2 no longer downloads the same build twice. Core publishes its amd64 build under five names that cover three instruction-set levels, and Sash asked for all five: the unsuffixed build is compiled at the same level as the newest one, and the `compatible` build at the same level as `v1`. A processor that rejected the newest build rejected the unsuffixed one for the identical reason, and `compatible` sat behind its twin so it could never be reached. Sash now walks the three levels once each, so a machine that needs the oldest build stops paying for a build it cannot run. Machines whose processor accepts the newest build were never affected.
- A failed or cancelled Core staging no longer leaves its directory behind. `stageCore` extracted the build into a temporary directory and then tried to remove that directory while the executable was still inside it, so the removal could only fail and the failure had to be ignored; `core-service.ts` carried a second copy of the same workaround for an abandoned update. Each directory now belongs to whoever must remove it, so an abandoned update clears itself. A processor that rejects every published build previously left one directory holding an extracted Core in the data folder's `temp` folder per attempt.
- A failed scheduler stop no longer leaves the daemon's event observer running. The daemon closed its event observer only after stopping its scheduler, so an error from the stop left the timer sampling for a listener that had already shut down. The two cleanups now run independently, so a daemon that failed to shut down cleanly stays retryable.
- The Core version Sash reports is read from disk instead of remembered. The read cached its result against the file's modification time and size, and release tags of the same shape have the same length, so a record rewritten in the same millisecond as the previous one read as the version it replaced. Sash is the file's only writer, so there was nothing for the cache to reconcile.

### Changed

- The start-at-login status is observed instead of held for thirty seconds. Sash read the registry entry and kept the answer for a fixed period, so a change made outside Sash — another tool, or editing the entry by hand — kept reporting the previous status until the cache expired. The service now owns the status and publishes each observation, so `sash autostart status` and the dashboard reflect a change as soon as Sash notices it.
- Comments restating the code were removed across the codebase. A comment outlives the situation that produced it and keeps steering later edits, so only what the code cannot express was kept: constraints imposed by an external system, ownership and security invariants whose removal would let a refactor delete a check, and the lenient-read contracts that let a malformed record count as absent. No behavior change.

## [0.3.1] - 2026-09-25

### Fixed

- A configuration reload no longer gives up after five seconds. The Core answers a reload only once it has finished applying it — it loads every provider for the first time, and fetches any geodata database it still needs, while holding its configuration lock — so a provider that took ten seconds made Sash report a failed reload and then restore the previous core config on disk while the Core was already serving the new one. The reload now carries a three-minute budget, and a reload that runs out of budget is no longer mistaken for a refusal: the new core config stays on disk, the applied configuration stays where it was so the next change reconciles it, and the message says the outcome is unknown instead of claiming the Core refused it.
- Profile changes no longer report a failure for work that succeeded. Selecting, renaming, reordering, importing, removing and updating profiles all wait in Sash's one mutation queue behind whatever change is already running, and a change that alters the core config is then validated and reloaded before Sash answers — several minutes when a geodata mirror has to be tried. `sash profile rename` had no budget of its own beyond a five-second default, so it printed "HTTP request deadline exceeded" while the rename was already saved, and `sash profile use` printed the same while the new profile was already live. Every profile change now carries a budget that outlives that work, with the daemon-side budgets it must cover named beside it.
- `sash restart` now gets the same 45-minute request budget as `sash update` and `sash start`. A restart runs the same preparation path — installing the Core, seeding geodata and validating the configuration — so the previous 20-minute cap could report a deadline while the restart was still downloading.

### Changed

- `sash doctor` probes the Core download sources through the transport Sash would actually use, and says which one it measured. The probes used to leave the machine directly while real downloads go through the proxy environment variable, or through Sash's own Core when it is running, so the check could call every source unreachable while a download would succeed, or the reverse. The advice now names the transport to check, and a probe gets a fifteen-second budget instead of five, so a reachable mirror is no longer reported as unreachable. When Sash did not answer the status query, the check reports a direct connection, which is the path a download takes while Sash is stopped.
- The dashboard's restart action drops a guard that could never be reached, because the reachable one covers it.

## [0.3.0] - 2026-09-23

### Added

- `sash update --cancel` abandons a Core download that is already running, and Ctrl+C during `sash update`, `sash start` or `sash restart` cancels that download instead of only killing the command. The download belongs to Sash, so it used to survive the command that started it with no way to stop it short of `sash stop`: a second `sash update` reported "A Core download is already in progress" and nothing else could intervene. Any other disconnect still detaches and leaves the download running. `sash status` now shows the live stage and size of an in-flight download, and the dashboard shows a cancel button beside it.

### Changed

- Core downloads and release-metadata lookups now leave through Sash's own Core when it is running, and only then fall back to a direct GitHub connection and the release mirrors. An explicit `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` still wins when Sash inherited one. Downloads run in Sash rather than in the command that asked for them, so a proxy variable set after Sash started never reached them; routing through the running Core removes that dependency and is usually the faster path. `sash status` reports which transport is in use, and a loopback refusal still warns and retries directly once.
- The Core update request budget is now 45 minutes, comfortably above the daemon-side download, mirror and validation budgets, so the command no longer reports a deadline for work Sash is still doing.
- Core update progress redraws one line in place on a terminal instead of printing a line per half-second sample, and the daemon no longer broadcasts a full status read per downloaded chunk (~16 per second with the dashboard open).

## [0.2.13] - 2026-09-23

### Added

- Applying a configuration no longer has to restart Core: when only the selected profile changed, Sash publishes the generated core config and asks Core to reload it through `PUT /configs`. Core swaps proxies, rules and DNS in place, so established connections keep their current outbound and only new connections wait for the reload. Selecting a profile, saving the selected one, and updating it now apply immediately; a reload the Core rejects restores the previous core config on disk and leaves the saved state pending for a retry.

### Changed

- The dashboard's apply confirmation is gone, because applying a profile no longer interrupts connections. The remaining Apply path — a proxy port or LAN change, which rebinds Core's listeners on a restart — keeps its description of what a restart costs, and `sash restart` reports which of the two paths it took.

### Fixed

- Sash now mints replacements for blank credentials found in a stored manifest instead of starting with none. A `secret` or `daemonSecret` that was missing or empty on disk previously read leniently as `""`, which left Sash running but unreachable: every CLI bearer was rejected, and the generated core config published an unauthenticated Core controller.

- The dashboard file server now admits only paths that resolve inside the asset root, replacing a `..` segment match. The Core gateway's mutation allowlist counts path segments after percent-decoding, so an encoded separator cannot read as one segment locally and two upstream. Neither boundary was reachable through the request pipeline, which normalizes both away before routing.
- Remove dead observation state from `collectRuntimeStatus`, collapse the duplicate `CoreReleaseResolution` declaration in `core.ts`, and document what `CoreUpdateRuntime.startAndVerify`'s version argument selects. No behavior change.

## [0.2.12] - 2026-09-14

### Changed

- Unify runtime status mapping: replace the event-to-CLI mock adaptation in `src/status-watch.ts` with a direct, deterministic mapper (`cliStatusFromDaemonStatus` in `src/status.ts`), keeping CLI `--json` contract output identical while sharing one code path between query and event observations.
- Consolidate dashboard HTTP transport and Core types: expose `SashClient.rawRequest` and harmonize Core error parsing so the WebUI uses `SashClient` across all endpoints; centralize upstream Core API DTOs in `src/mihomo-api.ts` and re-export them in `web/src/types/`.
- Decompose giant dashboard components: extract `ProfileCard.vue` from `ProfilesView.vue`, `ModeControl.vue` from `OverviewGeneralPane.vue`, and `ConnectionRow.vue` from `ConnectionsView.vue`.
- Realign profile boundaries: move disk I/O, ID allocation, update-scheduling policies, and configuration rendering from `profiles.ts` into `profile-service.ts`, keeping `profiles.ts` pure and eliminating type-level import cycles.
- Unify daemon route registration: assemble the full route table in `src/daemon/routes.ts`, move Core gateway filtering to `proxy.ts` and dashboard routing to `static.ts`, leaving `router.ts` as a focused dispatch engine.
- Extract `CoreControlService` from `src/daemon/app.ts` into `src/daemon/core-service.ts`, scoping Core lifecycle orchestration and update state while narrowing `DaemonContext`.
- Consolidate the loopback proxy-refusal fallback into one shared policy used by both HTTP pipelines; behavior is unchanged.
- The API client now requires an explicit transport: Node callers inject the loopback direct dispatcher while the dashboard passes its browser transport, so local API traffic can never fall back to ambient `fetch`.
- Reorganize internals without behavior change: the system proxy manager lives beside its Windows backend under `src/sysproxy/`, and the CLI's background-process connector is renamed to `daemon-session.ts`.

## [0.2.11] - 2026-09-13

### Fixed

- Dashboard notifications no longer cover the "Apply configuration" button: the notification stack now opens just below the pending configuration bar instead of overlapping it.

## [0.2.10] - 2026-09-13

### Changed

- Vocabulary and copy alignment across CLI, WebUI, and diagnostics: strictly standardize on "Sash" for the background process and "Core" for the network engine, removing deprecated references to "daemon", "sashd", and "management".
- PIDs stay strictly in `--json` output; prose in startup and lifecycle diagnostics no longer prints process IDs.
- In Chinese locale, standardize on "应用配置" (Apply configuration) to align with English, Profile concepts, and CLI output; change "本地接口端口" to "本地 API 端口"; update "控制台主题 / 显示语言" to "面板主题 / 显示语言".
- Clarify connection list pause/resume action in Chinese as "暂停 / 恢复", and broaden proxy group empty hints to cover local profile imports.
- Update PowerShell completion descriptions in `docs/completions/sash.ps1` to eliminate legacy terminology.

### Fixed

- Localize the direct node card subtitle in the dashboard's Overview page, replacing hardcoded English "Direct" with the active locale's string.

## [0.2.9] - 2026-09-13

### Added

- Packages now carry a bootstrap manifest: the Core and geodata releases current at publish time (tags, sizes and publisher SHA-256 digests). When the GitHub release API is unreachable, Core installs and updates verify mirror downloads against this manifest instead of failing, and the result notes the pinned version until `sash update` can run online. An explicit `SASH_CORE_VERSION` pin for another release still requires the release API.
- When the Core cannot download its geodata databases through any mirror, Sash downloads the missing database itself through the same verified pipeline and places it in the data folder, so profiles with GeoIP or GeoSite rules can start on networks where only the mirrors are reachable.

## [0.2.8] - 2026-09-13

### Changed

- Reduce idle resource use while the dashboard is open: Sash caches start at login and Windows system proxy observations for 30 seconds instead of spawning registry probes on every 5-second status sample, and `sash status` reads the start at login state from the running Sash instead of probing the registry itself.
- The dashboard pauses Core resource polling while its browser tab is hidden and refreshes immediately when it becomes visible again, matching the existing WebSocket behavior.
- Enable the V8 compile cache for the CLI, Sash background process and start at login entries through thin launchers, trimming startup time on repeated runs.
- Sash caches the Core install record instead of re-reading it on every status sample, and the profile scheduler no longer broadcasts a state change when a 15-minute cleanup removed nothing.

### Fixed

- Rotate Core logs one generation at Core startup once they exceed 10 MiB; `mihomo.log` no longer grows without bound. Rotation is best-effort and never blocks Core startup.
- Cap concurrent WebSocket streams through the local API at 64, matching the existing event stream limit; excess upgrades are rejected before reaching Core.

## [0.2.7] - 2026-09-13

### Added

- The dashboard's Stop Core now asks for confirmation like Apply does; a single misclick no longer drops every proxied connection.
- A dedicated toast reports renames, and profile loading shows a spinner with a retry on failure instead of flashing the empty state.

### Changed

- Dashboard notifications: identical messages fold into one toast with a repeat counter, the stack caps at five, non-error kinds auto-dismiss along a visible timer that pauses on hover or focus, and partial latency-sweep or update-all failures report as auto-dismissing warnings instead of permanent errors. Closing one connection no longer toasts; the row vanishing is the feedback.
- Mode and node switches show an in-flight spinner on the clicked control instead of only disabling the group.
- Copy pass across CLI and both dashboard locales: prose says "Sash" and "Core" (never daemon/sashd/management), next steps follow " — ", PIDs stay in --json, `sash update`/`sash upgrade` say "up to date", and single sentences dropped trailing periods.
- Empty states distinguish "Core is not running", loading and no filter matches on the proxy, connections and rules pages; the logs page says when the Core is stopped instead of listening forever.

### Fixed

- `sash profile list` printed every profile on one line; each profile gets its own line again.
- Error toasts no longer hide behind the rename dialog; the toast layer is topmost.
- An invalid proxy port shows an inline hint instead of silently refusing to save, and the profiles download field rejects non-http(s) input up front.

## [0.2.6] - 2026-09-12

### Added

- Retry remote fetches and Core downloads without the proxy when a loopback proxy (often Sash itself, not yet running) refuses the connection, printing `proxy <host>:<port> refused connection — retrying without proxy`. Profile subscription fetches stay strict and never fall back. The Core update progress carries this note to `sash start`, `sash update` and the dashboard.
- `sash start` prints Core download progress while the first install runs instead of waiting silently, and the dashboard shows the live stage, size and notes while Core installs or updates.
- `sash upgrade` reads the npm registry from the user configuration (`.npmrc`, `npm_config_registry`) instead of only the default registry, announces its restart phases, and refuses concurrent runs instead of colliding inside npm.
- `sash upgrade` rolls back to the previous version when the new daemon fails its health check, and re-registers start at login when the upgrade moved its paths.
- Login startup retries with backoff (10s/20s/30s) before giving up, records each outcome in `state/login-start.json`, and surfaces it: `sash status` appends a failure note to the start at login line and `sash doctor` reports it as the new `login-start` check alongside new `geodata` and `network` (download-source reachability) checks.
- `SASH_CORE_VERSION` pins the Core release tag and skips the latest-release lookup; `docs/usage.md` now documents installing Core and geodata offline, and release-resolution failures name the next step (GITHUB_TOKEN for rate limits, HTTP_PROXY or the offline path for unreachable networks).
- A second geodata mirror (gh-proxy.com); geodata mirror retries walk the mirror list with a validation budget sized for downloads (180s).

### Changed

- The loopback proxy refusal hint no longer suggests running the very command that failed; it now asks to check the proxy or unset HTTP_PROXY.
- `sash update` states that the proxy pauses briefly while the Core binary is replaced, and `sash upgrade` suggests `sash start` rather than `sash stop && sash start` when Sash was not running.
- Warn once when `ALL_PROXY` uses a non-http(s) scheme instead of ignoring it silently.

### Fixed

- `sash upgrade` no longer hides a Core that fails to start on the new version: it prints the failure and exits with code 1 while keeping the completed package and daemon upgrade.
- Interrupted geodata downloads no longer poison later starts: files written during a failed validation are removed, databases the Core reports as unparseable are cleaned up by name, and parse errors count as geodata failures eligible for mirror retry.

## [0.2.5] - 2026-09-12

### Changed

- Consolidate internal modules with no behavior change: Core update check, progress, polling and transaction code live in one `core-update` module; Core binary, archive and install-record helpers moved into `core.ts`; log tailing merged into log following; the daemon entry shim merged into `daemon/entry`; profile metadata parsing merged into `profiles`; the misleadingly named `api`, `daemon-client` and `installation` modules are now `mihomo-api`, `sash-client-node` and `sash-installation`; `RoutingMode` is defined once in the shared API contracts.
- Remove the unused `CoreSupervisor.restart` shortcut and the single-platform system-proxy factory.
- Keep CLI logic beside its command, move the autostart modules into `src/autostart/`, give daemon status aggregation its own module, declare daemon API routes next to their handlers, and split streamed downloads out of `http.ts`. Loopback API reads now fail fast instead of retrying with backoff; startup waiting stays with the daemon's higher-level polling.

## [0.2.4] - 2026-09-11

### Fixed

- Relax the default daemon startup timeout from 10 to 20 seconds, preventing premature process termination during Windows cold start and post-install Defender scanning.
- Restore the running Core process after `sash upgrade` restarts the daemon if Core was active before the upgrade.
- Clarify proxy connection failures with actionable copy (`proxy <host>:<port> refused connection — start Sash (sash start) or check HTTP_PROXY`), and fall back to direct requests for npm registry lookups when a loopback proxy is unavailable.

## [0.2.3] - 2026-09-11

### Changed

- Keep a browser session by reloading its persisted hashes when Sash starts instead of exchanging it through a signed handoff. Restarting Sash no longer needs a new `sash web` authorization, and the `/sash/web/continue` endpoint, its derived tokens and the health advertisement are gone; an expired or revoked token now surfaces as an ordinary `401`.
- Read damaged local records leniently instead of refusing to start: a profile entry with unusable metadata is skipped instead of discarding the whole list, stored settings ignore unknown fields and fall back per damaged field, a corrupt or oversized Core update journal reads as absent (it previously blocked startup with no way out), and the daemon PID, install, lock and web-session records ignore fields they do not use.
- Recover an interrupted Core update from the `.bak` binary and the committed install record instead of a four-phase journal. The journal is written once before the swap and once after the health check; an interrupted run rolls back to the recorded previous state, and a missing backup no longer fails closed.
- Inspect the system proxy under the same state lock as writes, served from one short-lived cache: generation counters, in-flight deduplication, the "change in progress" placeholder and the per-write journal byte comparison are gone, and an inspection during a write now waits instead of guessing.
- Track the owned Core by its child handle rather than a generation counter, and subscribe to the daemon event stream without re-reading the PID file a second time.
- Read profile source text directly for editing and content comparisons. Damaged source text can be opened for repair; save, activation and Apply validate configurations.
- Use one frozen committed application state and a shared typed client request boundary.
- Shorten development guidance and keep documentation and tests focused on current behavior.
- Add SVG architecture diagrams and condense the usage, backend, frontend and startup guides.

### Removed

- About 1,400 lines across source and tests (roughly 700 net) that guarded against opponents that do not exist: the browser-session continuation chain (HMAC-derived tokens, boot-id binding, `/sash/web/continue`, the 409 reconnect signal and its tests); the Core update journal's prepared/swapped/restoring/verified phase machine, its exact-key parsing, the byte comparison of install records and the write-only `installedAt`/`assetName` fields; the system-proxy inspection cache with its generations and the journal compare-and-swap ceremonies; `bounded-file.ts`; `process-command-path.ts` and the command-line identity helpers nothing called; doctor's backup re-validation (advice now only checks that a backup exists); the `sash upgrade` double registry lookup and `previousVersion` bookkeeping; dead HTTP and download options (`buffer`, `bodyInactivityTimeoutMs`, SHA-512 support) and the second SHA-256 re-validation inside `downloadToFile`; the daemon's installation-path identity fingerprint; profile-cleanup's file-side realpath check; the pre-subscribe daemon identity re-read; and a set of test-only exports.

## [0.2.2] - 2026-09-10

### Fixed

- Core installs and updates no longer depend on a PowerShell 7 CPU probe that standard Windows does not ship: its silent failure denied the faster v3 build to nearly every Windows machine. The staged build is now preflighted directly (`-v`); a processor that cannot run it rejects it with an illegal-instruction exit and staging falls through to the next published variant.
- `sash status` no longer spends a PowerShell/registry round-trip probing the OS proxy state when a healthy daemon already reported it.

### Removed

- About 2,800 lines of machinery that guarded against opponents that do not exist: an inode/mtime profile cache defending against out-of-band edits of immutable files, a slow-mutation reporting rig and purpose labels threaded through three layers for no consumer, a 500ms supervisor status cache under an already-throttled event observer, a post-spawn version re-check the update transaction already closes, dead redirect dispatchers and a meaningless `manualRedirect` option at seven call sites, and — in the dashboard — request-generation counters, cross-tab ownership arbitration and optimistic-transaction rollback pointed at a single-user loopback daemon. Also gone: the one-off trace script and 17 tautological/contract-mirror tests.

## [0.2.1] - 2026-09-10

### Changed

- Install before stopping anything in `sash upgrade`. The package is now replaced while the daemon keeps running, and only then does the daemon restart onto the new code (`--no-restart` skips that step and prints the command instead). This fixes a deadlock the previous order could not survive: on a machine whose only route to the npm registry is the proxy the daemon serves — a laptop behind its own Core, which is exactly how `sash` is often used — stopping the daemon first killed the proxy and made the install impossible. A failed install no longer needs the daemon restarted on the old version, because nothing was stopped. Core is untouched either way: its binary lives in the data directory, not in the npm package.
- Report a version mismatch instead of hiding it. A daemon keeps executing the code it started with, so after any install that was not followed by a restart (manual `npm install -g`, `--no-restart`, an interrupted restart) `sash status` prints `0.1.7 running · 0.2.0 installed — run sash stop && sash start to load it`, and `sash doctor` raises the same as a warning. `--json` gains `restarted` from `sash upgrade`.

### Upgrade note

Upgrading from 0.2.0 with `sash upgrade` is fine on a normal network. If this machine reaches the npm registry only through the proxy Sash serves, 0.2.0's own updater still stops the daemon first and cannot install itself: run `npm install -g @astralyn/sash@0.2.1` while Sash keeps running, then `sash stop && sash start`. From 0.2.1 on, `sash upgrade` installs before it stops anything and works in both cases.

## [0.2.0] - 2026-09-10

### Changed

- Rewrite the CLI's user-facing wording around the user's concepts instead of the implementation's. `sash status` no longer prints the internal `desired`/`applied`/`observed` split as `proxy desired`, `daemon applied` and `os proxy`; it prints one `system proxy` line that names the next step when the two sides disagree (`on — not applied to Windows yet; run sash proxy on`, `off — Windows is still set to 127.0.0.1:18890`). The headline is `Sash is running · Core running (v1.19.30)` instead of `sashd running (PID=…), core running (PID=…)`, and PIDs move to where they help: troubleshooting lines and `--json`. `sash doctor` prints check names (`Start at login`, `System proxy`, `Windows connections`) instead of internal ids and states what to do next, and `sash auto`, `sash proxy` and the profile commands drop their own internal vocabulary (`Management started…`, `Runtime mode set to…`, `Saved profile 1757… revision 1`) for plain sentences that name the command to run. `--help` names the Core and Sash consistently. AGENTS.md gained a Copy and Vocabulary section so the next change stays consistent; JSON fields, `doctor --json` check ids and exit codes are explicitly frozen.

- Replace the self-upgrade transaction with a thin npm flow. `sash upgrade` resolves the exact release from the npm registry, stops the daemon, runs `npm install --global @astralyn/sash@<version>` from the installation prefix and starts the daemon again. The upgrade journal, startup barrier, package staging and candidate probe, shim/launcher replacement, upgrade authorization grants, HMAC-signed runtime handoffs, installation instance registry and autostart capture/apply helpers are gone, along with the `/sash/upgrade/*` routes and the daemon's upgrade reservation API.
- Stop re-validating what Sash itself produced. The CLI and dashboard type daemon responses instead of re-parsing them, settings are validated once in `settings.ts`, profile YAML is parsed once per source, the delay target is checked at the CLI and HTTP input boundaries only, and `contracts.ts` keeps only `parseApiErrorBody` (366 to 142 lines).
- Stop treating Sash's own local state as untrusted. `sash.json` is read leniently and no longer byte-compared on every mutation, the Core install record ignores its legacy `sha256` field, `state-lock.ts` reclaims dead-owner and unreadable lock files instead of blocking until the user deletes them (438 to 244 lines), and `bounded-file.ts` drops the no-follow and descriptor-identity ceremony.
- Accept the configuration the Core accepts. Subscription YAML is parsed once with a plain `YAML.parse` (no 50-alias cap), share-link detection and the `listeners:` ban are gone, subscription redirects only have to be absolute http(s) URLs, and the `proxies`/`rules` shape heuristic is gone. The Core's own pre-flight config check remains the authority; size caps remain.
- Keep browser sessions across daemon restarts. Session hashes and boot ids are written to `state/web-sessions.json` (mode `0600`) and exchanged through `POST /sash/web/continue`, replacing the signed upgrade handoff that used to carry them. Only hashes are stored, so the file alone cannot authenticate anyone.
- `sash upgrade --json` prints one result object and routes npm output to stderr; the report is `{current, target, available, compatible, supported, installation, prefix?, node, requiredNode?, reason?}` with no pending or recovery phase.
- Drop the Core runtime capture/restore path that only the upgrade handoff used: `core-runtime-state.ts`, `MihomoApi.runtimeState`/`restoreRuntimeState`, `RuntimeLifecycle.restore()` and the upgrade-only `AutostartService.repairAfterUpgrade`. Routing mode and proxy-group selections therefore reset on any restart, exactly as they already did for `sash restart`, instead of being preserved across an upgrade only.

### Fixed

- Start on a configuration that uses GEO rules on a network without direct access to `github.com`. The Core downloads its geodata databases (`geoip.metadb`, `geosite.dat`, `country.mmdb`, `GeoLite2-ASN.mmdb`) while loading a configuration, and it fetches them itself, ignoring `HTTP_PROXY` — so a first start deadlocked: no Core without geodata, and no way to fetch geodata without the Core's own proxy. The pre-flight check now recognizes a geodata download failure instead of reporting "Core rejected generated configuration", retries once with `geox-url` rewritten to the release-mirror hosts, and applies the retried configuration, which leaves the databases and a working source in the data directory. A failure after the retry says so explicitly and names the two ways out (a trusted `geox-url`, or pre-seeded files); a system-wide tunnel also works, a proxy environment variable does not.
- Let `GITHUB_TOKEN`/`GH_TOKEN` reach `sashd`, which performs Core release metadata and asset downloads. The daemon was spawned with a fully scrubbed environment, so the token support could never take effect where it was needed: with the anonymous GitHub API quota exhausted (a shared or datacenter exit IP), `sash update --check` succeeded through the token while `sash start` failed with `HTTP 403` on the same machine. Core, npm and helper children still receive no credential.

### Removed

- Delete the self-upgrade machinery (`upgrade-*.ts`, `installation-registry.ts`, `package-health.ts`, `signed-file.ts`, `daemon/upgrade.ts`, the dashboard-manifest runtime probe) and its tests, plus the now-unreachable `core-runtime-state.ts`. The bundled entries are now `cli.js`, `daemon-entry.js`, `autostart-entry.js`, `webui.js` and `installation.js`.
- Delete `docs/self-upgrade-design.md`.
- Drop the `sashUpgradeProtocol` package field.

### Upgrade note

Upgrading from 0.1.7 requires one manual `npm install -g @astralyn/sash@0.2.0`: the 0.1.7 updater verifies the target package against the removed handoff protocol and probes removed bundled entries, so it refuses this package. From 0.2.0 on, `sash upgrade` works as usual.

## [0.1.7] - 2026-09-10

### Fixed

- Keep Sash upgrades working from 0.1.3 and 0.1.4: their updater writes the runtime handoff with three extra fields and re-reads it while the transaction runs, so accept that legacy schema and keep writing it back unchanged until the handoff is cleared.

## [0.1.6] - 2026-09-10

### Added

- Keep the most recently committed manifest as `sash.json.bak` and let `sash doctor` point to it when `sash.json` is corrupt, so settings and the profile index have a recovery path.

### Changed

- Ship `dist/` as self-contained single-file bundles, one per process entry (`scripts/build-dist.mjs`). Runtime dependencies are compiled in with their license notices (`dist/*.LICENSE.md` and inline), move to `devDependencies`, and `npm audit` covers the whole tree again.
- Load CLI command modules lazily and only initialize what each command uses: `sash version` and `--help` drop from roughly 350 ms to under 100 ms of startup.
- Read the Windows login-startup registration with `reg.exe query` instead of a PowerShell host; fall back to the base64 PowerShell inspection only when the console code page would garble the value (non-ASCII profile paths).
- Replace the development-only `adm-zip` ZIP fixture writer (whose advisories cannot be resolved without reintroducing another) with `yazl`.
- Unify error-message formatting, narrow module-internal exports, give custom error classes their names, and record upgrade-access parse failures in the daemon log.
- Add unit coverage for the profile-update scheduler, dashboard session exchange, runtime event subscription and format helpers; document `sash doctor` in the README; correct the architecture note's dashboard-refresh description to SSE push.

### Fixed

- Report a specific "already in use" error including the port when another process owns the daemon port, instead of a generic startup failure.

## [0.1.5] - 2026-09-10

### Changed

- Simplify internal plumbing without changing command or dashboard behavior: one daemon client factory, one loopback request gate for HTTP and WebSocket upgrades, one credential environment list for child processes, and one signed-file helper for upgrade handoffs.
- Stop re-validating daemon-owned response bodies in the CLI and dashboard. Identity, browser credential, upgrade handoff and daemon status boundaries keep their checks.
- Resolve Core release metadata (tag, assets and compatible asset names) in one place for both update checks and downloads.
- Fold test helpers out of the collected test glob, start mock Core servers through the shared harness, and keep one upgrade recovery case per recovery path instead of the full boundary matrix.
- Share one harness across the browser verification scripts, wire them as `npm run verify:ui*`, and drop the orphaned contrast script. Dialog scroll locking now lives with the focus composable.
- Drop unused helpers (`tailFile`, the mutation queue status field) and single-use autostart modules; report one line of error detail from a single formatter.
- Update the architecture notes to describe the retained `sash upgrade` behavior.

## [0.1.4] - 2026-09-10

### Changed

- Check Core archive integrity once during download and trust installed files under local account permissions. Remove executable hashing and version-only digest migration from startup, updates, recovery and doctor; retain configuration validation, verified process termination and startup rollback.
- Select Core builds using CPU and OS instruction support, preferring supported v3/v2/v1 assets and using compatible/v1 when detection is unavailable. Record the selected asset and start a newly installed Core once.
- Let npm prepare Sash packages and dependencies, run one candidate probe, and track package directory identity instead of per-file hash manifests. Preserve interrupted upgrades and report leftover cleanup as a warning after restoring runtime and startup admission.
- Build one npm tarball in CI, test it on every supported platform, and publish that exact artifact from successful CI for the release commit. Separate type-checking from tests and remove duplicate local/publish acceptance steps.
- Complete all release checks before npm publication; after upload succeeds, only tag the source commit and create the GitHub Release. Remove registry polling and repeated provenance, installation and runtime verification from the publish workflow.

## [0.1.3] - 2026-09-10

### Added

- Add `sash status --delay <name>` for explicit node/group latency observations, with distinct timeout/failure states, JSON results and non-overlapping 30-second sampling with `--watch`. Ordinary status never initiates outbound tests.
- Ship PowerShell 7 completion for command paths, options and fixed choices, including quoted arguments and cursor-aware parsing without executing Sash or network requests.
- Detect additional Windows connection-specific proxy records in doctor and explain their management limits without exposing or editing the binary records.
- Add authenticated `/sash/events` snapshots and `sash status --watch`, including reconnect across daemon replacement, terminal redraw and newline-delimited status JSON without starting a stopped instance.
- Add persistent proxy-group collapse choices, latency sorting with distinct timeout/failure feedback, page jumps and first/last navigation, and recoverable dashboard chunk-loading errors.
- Add isolated Chromium/Firefox dashboard smoke checks for desktop/mobile layouts, live interactions, traffic reconnects and rendered color contrast through `npm run smoke:ui`.
- Add `sash doctor [--json]` to diagnose installation/assets, manifest corruption, Core hashes, runtime/desktop integration and listener conflicts without initializing or repairing application state. Include specific repair advice and preserve unknown observations.
- Add `sash update [tag] --check` and `--json`, with live preparation/download/verification progress from the daemon. Keep checks free of installation and management startup, and keep progress reads independent of the update result.
- Add saved-profile CLI operations (`list`, `use`, `add`, `update`, `rename`, `remove`), system-proxy controls, runtime routing modes and `sash stop --core`. Preserve explicit Apply semantics, support profile IDs or unique names and JSON results, and keep stopped profile queries free of initialization writes.
- Add `sash upgrade [version] [--check] [--json]` for complete Sash self-upgrades. Prepare and verify npm dependencies before downtime, coordinate shared instances, restore applied Core/proxy state and browser access, preserve pending edits and login startup, and recover failures or interruptions through an independent worker and durable command launcher.

### Security

- Replace production ZIP parsing with the read-only `yauzl` reader and stream validated entries with cancellation and size checks. Exclusively create extraction output so existing files, hard links and symbolic links are preserved. Keep `adm-zip` only for test archive generation; its affected extraction APIs are unused and it is absent from production dependencies.
- Disable controller redirects, strip hop-by-hop gateway headers, and expire idle browser sessions after 12 hours with sliding renewal.
- Verify release downloads while streaming, keep downloaded archives private on POSIX, and retain integrity/ownership checks throughout npm package replacement and cleanup.
- Remove alternate controller sockets/pipes and tunnels from generated configurations, and reject custom listeners before changing a running Core.
- Require authentication to read settings and profile metadata; redact subscription URLs from unauthenticated daemon status while preserving authorized CLI and dashboard access.
- Record extracted Core binary SHA-256 digests and verify installed, staged and rollback files before execution or recovery. Authenticate existing version-only records against official release artifacts before adding their digests.

### Fixed

- Resolve Windows short paths and directory aliases during registry, journal, staging and process-owner checks, including recovery while the package slot is temporarily absent; retain executable, lease, boot and authenticated API verification.
- Detect share-link subscription formats with credential-free YAML guidance, unify YAML alias limits and preserve unknown empty provider quota fields.
- Serve dashboard bodies and lengths from one file descriptor, close it on HEAD/disconnect, explain missing UI assets and include the manifest path in state-read failures.
- Try both installed PowerShell hosts for WinINet notification, retain verified registry changes with actionable fallback guidance if notification is unavailable, and allow 20 seconds for antivirus scanning during a new Core binary's first verification.
- Cancel CLI stream readers before normal exit when their output pipe closes, avoiding a Windows Node assertion during forced exit while retaining exit code `0`.
- Preserve traffic history through brief WebSocket reconnects, keep errors readable until dismissed, pause transient notices on hover/focus, and show snapshot failures without requiring hover.
- Use accessible theme colors for secondary buttons and connection tags, expose sort/toggle state to assistive technology, and reflect profile-update exclusion in card controls.
- Capture log tail and follow position from the same open file to avoid repeated lines during append/rotation, clean up backpressure listeners on cancellation, and exit successfully when the CLI output pipe closes.
- Distinguish a new Core start from an already-running instance and print its actual applied port while saved edits remain pending.
- Keep installation discovery consistent during atomic instance publication and concurrent unregister, so a recovering upgrade does not mistake temporary files for unknown owners.
- Retry installation lock acquisition when another owner releases between contention and inspection, without deleting another attempt's temporary file.
- Keep mirror download progress monotonic and preserve Windows process paths containing Unicode during identity inspection.
- Recheck process liveness before treating a stale process-census entry as an unidentified upgrade owner, and preserve subprocess JSON error details in upgrade diagnostics.
- Keep runtime routing-mode requests outside the application mutation queue and reject missing or changed Core ownership.
- Preserve HTTP status errors when controller, release or subscription error bodies are oversized or unreadable, and stop release lookup fallback after cancellation.
- Keep all CLI logs readable when settings are corrupt and separate long status labels from their values.
- Distinguish warning logs from errors, count live connections in paused close-all controls, label connection sorting correctly, and allow longer group latency tests in the dashboard.

### Changed

- Reuse frozen parsed profile sources in a bounded per-daemon cache with file-identity invalidation; periodically prune recognized orphan/temp files after a 24-hour grace period while preserving active, recent, unknown and linked paths.
- Replace dashboard status polling with authenticated SSE, share daemon observations across subscribers, bound slow-client buffers and keep desktop startup checks from delaying runtime progress.
- Reuse unchanged proxy snapshots without hiding local selections or runtime replacement, memoize visible node/connection content, and keep large paused snapshots and busy sets shallow.
- Trim unused dashboard icons, theme helpers and translations; annotate the official icon package's factories during builds so unused icons are removed. Reduce first-load JavaScript from about 2.74 MB to 200 KB.
- Select Core release tags through the positional `sash update [tag]` argument instead of the ambiguous `--version` option; stop route matching at the first compatible route while preserving method-mismatch metadata.
- Run independent CLI status probes concurrently, expose JSON login startup status and management-start notices, and scope CLI stack traces to `SASH_DEBUG` with documented bare-command and exit-code behavior.
- Add authenticated upgrade reservations and private runtime handoffs. Preserve applied configuration, routing mode, node selections, proxy ownership and pending edits across controlled daemon replacement; exchange browser sessions only through a bounded upgrade continuation.
- Report the daemon's startup Sash version and installation identity, and register its data directory under a shared installation startup gate for coordinated upgrades.
- Back off failed scheduled profile updates, share in-flight updates across manual and scheduled callers, and keep profile downloads running when only Core is stopped.
- Expose active and queued daemon mutations with slow-operation diagnostics; share short-lived status probes while keeping safety decisions fresh and requiring authentication for forced probes.
- Cache immutable application snapshots per commit, expose saved-state revisions as `revisions.state`, and reject stale settings writes using `expectedRevision`. Keep status values consistent with their revision across slow probes.
- Automate release finalization in the publish workflow: verify published provenance on every run, smoke-test the registry package with a real Core on Windows, then tag the release commit and create the GitHub Release from its changelog section.
- Update dependencies: commander 15 and undici 8 (download and controller dispatchers stay on HTTP/1.1); build the dashboard with Vite 8 and @vitejs/plugin-vue 6.
- Remove the TUN and service-mode development-branch references from README and docs; TUN stays disabled in generated configurations and is no longer planned.

## [0.1.2] - 2026-09-08

### Added

- Add Windows login startup through `sash auto [on|off|status]` and the dashboard settings. Preserve the selected data directory and report stale or OS-disabled entries; bare `sash auto` reads status.
- Record login startup attempts and failures in a private rotating log, readable with `sash logs --startup` even when settings are invalid.
- Add a source development launcher with separate data and ports, plus a `build` command for the WebUI.
- Reorder profile cards with a long press and drag or Alt + Up/Down. Persist the order across dashboard refreshes without changing the active profile or reloading Core.

### Changed

- Make the daemon the only application state writer. Replace offline mutation, maintenance handoff and coordinated profile/Core transactions with one in-memory mutation queue.
- Store settings, profile metadata and selection in one atomic schema-2 `sash.json`; store profile sources as immutable `<id>/<revision>.yaml` files. No old-format or API migration is provided.
- Separate saving from applying. Profile edits, selection, scheduled updates and network preferences stay saved until Apply or `sash restart`; failed application preserves saved edits.
- Make `sash web` start management without Core, and make `sash restart` replace Core while retaining the daemon and browser sessions.
- Narrow Core updates to executable/install metadata. First installs and updates always complete health verification immediately, including a temporary start when initially stopped; retain rollback files until verification and runtime restoration succeed.
- Keep Vue, the existing WebUI and LXGW WenKai Lite font. Share Core controls, refresh Core resources independently by visible page, and retain caches and latency results across metadata edits.
- Remove TUN product fields, non-Windows desktop integration, raw settings editing in the dashboard, configuration reload aliases, `sash upgrade` and `sash update --force`.

### Fixed

- Cancel pending downloads and configuration validation on stop/shutdown; prevent stale responses from changing a replacement runtime.
- Wrap long proxy node names across the full card width and keep latency controls on the metadata row.
- Make profile card padding and unused space clickable while keeping rename, edit, update and delete actions independent.

## [0.1.1] - 2026-09-08

### Fixed

- Start a stopped Core update from its already validated configuration before normal profile publication, preserving coordinated rollback until the health check succeeds. This also fixes first startup after installing Core with `sash update`.
- Authorize dashboard HTTP and WebSocket control through private, single-use browser handoffs; keep credentials out of public health responses and preserve sessions across page refreshes.
- Keep the recovery dashboard available when Core startup fails without authorizing competing starts from unknown runtime observations.
- Fix native Windows log watching, clean font builds, temporary-directory aliases, private browser-handoff file checks and cross-platform test timing.
- Retry ownership-safe system-proxy cleanup when an explicit disable request repeats the saved off state.
- Preserve original transaction errors after successful rollback, retain causes on incomplete rollback and report stale settings snapshots as conflicts.

### Added

- Publish verified npm artifacts through GitHub Actions trusted publishing, with provenance and registry-install checks.
- Add an npm release runbook, external package smoke checks and dependency update configuration.

### Changed

- Defer TUN and Windows Service Mode to the `feat/tun-service-mode` development branch. This release provides local HTTP/SOCKS endpoints and system-proxy controls, with no TUN or service administration controls.
- Migrate enabled legacy TUN settings to off, reject new enable requests and explicitly disable TUN in generated configurations. Preserve original profile files and DNS/provider options; reject separate TUN listeners before publication.

## [0.1.0] - 2026-09-05

### Added

- The daemon HTTP API now has a shared browser-safe `SashClient` (`src/sash-client.ts`) covering the whole `/sash/*` surface with strict contract parsers; the CLI daemon client and the WebUI both build on it.
- The Settings page now has an "Edit settings file" button (top right, next to the header) that opens the full `sash.json` in a CodeMirror JSON editor. Saves are validated strictly — invalid JSON, unknown fields, port conflicts and non-loopback controllers are rejected without touching the disk — and changed managed keys are applied through the existing settings transaction machinery (core restart included where required). `daemonSecret` changes hot-swap immediately; `daemonPort` changes are persisted and the UI reminds the user that they take effect after a manual `sash restart`.

- Profiles can be renamed from the WebUI: a pencil button on each profile card opens a rename dialog backed by the new `PATCH /sash/profiles/:id` daemon endpoint. The rename touches only the profiles index (`profiles/index.json`) — the YAML file name is the timestamp id and the name never enters the generated core config, so no core reload is needed. Subscription updates keep the user-chosen name (matching Clash Verge Rev's behavior). The profile content editor button now uses a `</>` icon to distinguish it from rename.

- Cross-platform CLI lifecycle for installing, starting, stopping, restarting, inspecting and logging the managed runtime.
- First-run Core bootstrap, transactional Core updates, npm self-upgrade command and managed configuration commands.
- Platform-conventional private data directories with an absolute `SASH_HOME` override.
- Non-detached Core supervision with PID identity verification and conservative, fail-closed termination.
- Built-in Vue 3 dashboard is bundled in the npm package under `dist/ui/`, with no runtime dashboard download.
- WebUI includes Chinese and English localization with a Settings-page language switcher.
- Running `sash` with no arguments prints the same output as `sash status`.
- The system proxy is toggled from the dashboard or `PATCH /sash/settings`; there is no separate `sash proxy` command.
- Immutable `SettingsService` coordinates shared daemon/offline settings candidates, config validation and durable settings/config publication.
- Local profile library under `<root>/profiles/`: one timestamp-named YAML file per profile plus `index.json` metadata, active selection, provider update interval, quota/expiry data and persisted update errors.
- WebUI Profiles page with URL download, clipboard paste, local YAML import, Update All, profile cards, active selection, quota display and delete confirmation.
- Profile daemon API: list/add/import/activate/update/update-all/delete endpoints and scheduled due-profile refresh.
- Shared daemon/profile API contracts used by the server client and WebUI.
- State-changing daemon requests now accept the persistent CLI bearer or a per-boot WebUI token, with loopback Host validation.
- WebUI store/confirm regression tests and a minimal happy-dom Vue mount behavior harness are included in the normal Node test runner.
- Exact generated configurations are validated by the installed Core in an isolated temporary file before profile/config state is committed.
- One-time, crash-recoverable import of a qualifying pre-profile `config.yaml` into an active local profile, with conservative default-config detection and fail-closed validation.
- Versioned `sash.json` runtime schema with strict field validation and explicit v0 migration.
- Atomic daemon/start/runtime/mutation/settings leases for single-instance and cross-process state ownership.
- Durable first-install Core publication journal with publishing/committed crash recovery.
- Durable Core update journal recording previous/target install records and prepared/swapped/health-verified phases, including deferred health validation for stopped runtimes.
- Authenticated maintenance shutdown API returning an atomic Core-running snapshot for executable updates.
- Durable system-proxy ownership journal that snapshots and conditionally restores prior manual/PAC state.
- Windows/macOS/Linux and Node.js 24 CI matrix covering lint, tests, builds and actual tarball pack/install/CLI/UI smoke.
- Unified third-party notices for bundled Vue/Remix Icon assets and the separately downloaded runtime Core.

### Changed

- Daemon HTTP API reorganized into three namespaces: `/sash/*` is implemented by sashd, `/core/api/*` is the authenticated reverse proxy to the Core controller, and `/ui/*` serves the dashboard. Root-level aliases and the `/core/start|stop|restart|config/reload` paths are removed: Core lifecycle moved to `/sash/core/*`, health/status to `/sash/daemon/*`, and the two shutdown endpoints merged into `POST /sash/daemon/shutdown` returning `{ coreWasRunning }`. Success bodies no longer carry `ok` envelopes (empty successes answer 204), errors use a unified `{ error: { code, message } }` envelope with a fixed code set (`invalid_input`, `not_found`, `conflict`, `core_unhealthy`, `shutting_down`, `unauthorized`, `http`, `internal`), and 405 responses derive `Allow` from the route table.
- `PATCH /sash/settings` now takes a typed partial object (`{ mixedPort?, allowLan?, tun?, systemProxy?, daemonPort?, daemonSecret? }`) instead of string key/value pairs, and the dedicated `POST /sash/proxy/enable|disable` endpoints are gone — the system proxy is toggled through the same settings transaction, with the Core health check enforced inside `SettingsService.apply()` and reported as `409 core_unhealthy`.
- Any request carrying a non-loopback `Origin` header is rejected with `403 unauthorized`, not only mutations; WebSocket upgrades already behaved this way.
- WebUI page headers are unified: every page now uses the shared `PageHeader` component — an 80px bar matching the sidebar traffic panel whose bottom rule spans the full content width via a `--page-gutter` CSS variable. The Logs and Connections pages migrated from their bespoke toolbars; page-specific controls (search, filters, buttons) go through the component's actions slot. The mixed-port input no longer right-aligns its value.
- WebUI typography now embeds a bundled WOFF2 font (declared via `@font-face` with system fallbacks) and uses a coarser 12/14/16/18/20/24/26px size scale for readability.
- The embedded LXGW WenKai Lite font is now split at build time into 232 unicode-range WOFF2 chunks (via `cn-font-split`, wired in as a Vite plugin): the browser downloads only the glyph slices a page actually renders (~470 KB on first load instead of the full 5.1 MB single file), which eliminates the visible fallback-to-LXGW font swap on dashboard open. Fingerprinted assets under `/ui/assets/` are served with `Cache-Control: public, max-age=31536000, immutable`; other static files get a bounded one-hour cache.
- WebUI first-load JS shrank from ~629 KB to ~187 KB: non-default views load as async route chunks and the CodeMirror editor stack (~416 KB) only loads when a code editor dialog opens. Static UI responses now carry `Content-Length`.
- WebUI rendering overhead is reduced across the board: the dashboard store is shallowly reactive with replacement-based updates; the log stream batches WebSocket frames (~100 ms) instead of pushing per line; connection polling and the log WebSocket only run while their pages are open; proxy group delay tests commit in a single store write; collapsed proxy groups unmount their node cards; and the rules table paginates (80 rows per page) through a shared pager component extracted from the connections page. The sidebar clock pauses in background tabs.
- WebUI consistency cleanup: dead locale keys removed, duration/relative-time strings and confirm-dialog defaults moved into the locale files, hardcoded colors and z-index values replaced by design tokens, and connection-close/profile-rename calls now go through store actions instead of views calling the API directly.
- WebUI accent color is now an indigo-violet scale (light `#5558dd`, dark `#8f91f3`) replacing the previous teal; the traffic chart's upload series is warm orange to stay distinguishable, and `scripts/contrast-check.mjs` tracks the new palette.
- Proxy node cards are fixed-width (240px) and wrap instead of stretching, and the desktop Overview page scrolls its general and proxy panes independently.
- WebUI now uses a classic compact desktop-console shell with a 25px title strip, 170px live-traffic sidebar, recessed active navigation, dense profile/proxy rows, stream-style logs, tagged connection rows and grouped settings. The intentional combined General + Proxies Overview workspace and responsive bottom navigation are preserved.
- `sash restart` now restarts the whole runtime: the daemon exits through its serialized maintenance shutdown boundary and a freshly spawned daemon (running the installed code) starts the Core. Core-only restarts remain available from the dashboard. The daemon/Core maintenance-shutdown orchestration is shared between restart and Core updates.
- TUN privilege guidance now points at an elevated full `sash restart` instead of a stop/start sequence, since an elevated restart replaces the unprivileged daemon.
- npm installation is documented as the primary install path alongside the source-checkout `npm link` flow, and the `0.1.0` history is consolidated in the changelog.
- amd64 Core downloads now prefer the upstream broadly compatible x86-64 build, with v1 and the x86-64-v3 plain asset used only as availability fallbacks.
- WebUI functional iconography now uses tree-shaken Remix Icon line components behind the existing semantic icon API.
- Built-in WebUI now uses a flat, neutral Light/Dark console with a wide text navigation sidebar, compact settings and data rows, accessible controls, responsive mobile navigation, and a two-column Overview workspace that keeps common controls beside its mode-driven proxy panel.
- Repeated `sash start` requests now always enter the daemon lifecycle reconciler, so desired runtime and system-proxy state are refreshed even when a Core is already running.
- Shutdown acknowledges success only after Core/proxy cleanup; listener closure follows the response, while failed cleanup keeps the daemon scheduler available for retry.
- Log tailing and follow-mode growth reads use bounded 64 KiB chunks instead of whole-file or whole-delta allocations.
- The internal Core controller address is restricted to loopback hosts so its bearer is never sent to a remote endpoint.
- HTTP requests use absolute deadlines, bounded body ownership and method-aware retry defaults; state-changing requests are not retried unless explicitly requested.
- Remote profile redirects are validated hop-by-hop, reject HTTPS downgrade and cannot cross from public origins into literal private/loopback targets.
- WebUI navigation is Overview, Profiles, Logs, Connections, Rules, Settings; the legacy `#/subscription` hash redirects to `#/profiles`.
- Profile behavior is owned by a single `ProfileService` used by daemon routes and offline CLI commands. Config activation/update transitions snapshot and restore prior state on failure.
- Remote profile refreshes use in-flight deduplication, bounded network concurrency and serialized state commits.
- The legacy `subscriptionUrl` setting migrates once into the profile index and is then removed instead of remaining as a second source of truth; it takes priority over unmanaged-config import.
- Runtime config generation now has only two canonical inputs: the active profile or the built-in DIRECT-only default. The dead existing-`config.yaml` fallback pipeline was removed.
- Every Core start recompiles and validates `config.yaml` from the active profile and current settings. Remote profile responses are limited to 8 MiB.
- The default mixed port is consistently `7890`. Installed core version is read from `state/install.json` instead of duplicated in settings.
- Core updates download and validate the staged binary before stopping the existing runtime, and commit install metadata only after health checks pass.
- Overview proxy groups share a reusable component; WebUI runtime refresh, profile mutations, mode/proxy intent and polling are organized behind a stable store facade with one reactive state source and per-domain generations. The Overview page now composes focused general/proxy panes, while latency requests own their busy sets and captured runtime generation in one composable.
- Daemon integration tests and WebUI store tests are split by domain. Shared daemon fixtures have no top-level I/O and retain centralized instance, socket, scheduler and temporary-directory cleanup.
- Daemon status exposes a per-boot monotonic profile revision so scheduled profile publications trigger one coherent WebUI runtime refresh without adding heavy requests to every poll.
- `npm test` now runs server TypeScript, `vue-tsc`, backend tests and WebUI tests. WebUI TypeScript is included in Biome checks.
- The minimum runtime is Node.js 24 across package metadata, the early CLI guard, documentation and CI. Vite continues to use its Node API; unused archive/version dependencies were removed, and published backend source maps are disabled.
- Core/proxy transitions now pass through one serialized runtime lifecycle; proxy restoration precedes deliberate Core shutdown and readiness precedes proxy apply.
- Offline mutations reload committed settings under lock and refuse uncertain daemon/orphan-Core ownership.
- Core release mirrors are transport-only: official GitHub metadata selects the release and supplies the mandatory SHA-256 digest.
- Core updates stage outside runtime ownership, then hold runtime ownership across the daemon's atomic maintenance snapshot, offline publication and runtime restoration. A second controller-vacancy check runs inside the final mutation boundary.
- Core updates retain managed profile/config rollback snapshots until the binary outcome is durable, and runtime restoration re-reads final settings while using the healthy daemon's observed port.
- CLI commands now distinguish healthy, confirmed-offline and unresponsive runtime owners. Daemon clients, status endpoints, dashboard URLs and lifecycle output use the healthy daemon's observed port, while runtime/proxy status share one local system-proxy fallback and deduplicated error aggregation path.
- Core ZIP extraction accepts only the expected upstream executable basename; npm self-upgrade versions are restricted to strict semver or safe dist-tags.
- Core updates temporarily stop the daemon, validate the staged binary/config and recover interrupted `.bak` states before publication.
- System-proxy backends preserve manual, automatic/PAC and authentication-mode fields they modify; Linux automation is explicitly GNOME `gsettings` only.
- System-proxy capture, apply, recovery and inspection now use asynchronous child processes behind one operation queue. Same-generation reads share in-flight work, normal polling uses a short cache, and `?fresh=1` bypasses only settled cache entries.
- Daemon clients and the WebUI now parse successful health, status and proxy responses from `unknown`; internal proxy observation flags are required, while missing flags from legacy daemons are normalized only at the network boundary.
- Profile and settings preparation now exposes one-shot opaque publication capabilities instead of mutable prepared-state objects or positional commit booleans. Weak settings-source snapshots and strict profile snapshots retain their distinct conflict semantics.
- Daemon HTTP and WebSocket routing now share one origin-form request-target parser and explicit route table. Known method mismatches return `405` with `Allow`, dashboard redirects preserve root queries, and WebSocket streams are explicitly GET-only.
- npm packages now include `docs/`, lint is part of `prepublishOnly`, and package self-upgrade requires the daemon to be stopped so runtime/schema versions cannot overlap.
- The CLI is trimmed to lifecycle and diagnostics: `start`, `stop`, `restart`, `status`, `logs`, `web`, `update`, `upgrade` and `version`. Profile management, the system-proxy toggle and runtime settings moved to the web dashboard exclusively; the `sub`, `proxy` and `config` command groups were removed along with the offline-mutation paths that only served them. The `controller` and `secret` keys are now edited directly in `sash.json`.

### Fixed

- Package smoke verification now recurses into nested UI asset directories such as `dist/ui/assets/branding/` instead of asserting every top-level asset entry is a regular file.

- Proxy node delay buttons show only a spinner while testing (no "Loading…" text), and profile cards no longer wrap their meta line mid-phrase: the action buttons now overlay the card's top-right corner and the source/updated line is single-line with ellipsis plus a full-text tooltip, so it gets the whole card width.
- Profile card action buttons (rename/edit/update/delete) no longer also activate the profile through click bubbling; activation is restricted to the card's main body.
- All four WebUI dialogs now share a focus trap, Escape handling, focus return to the trigger, and a reference-counted scroll lock (previously nested dialogs could unlock page scrolling early). The two duplicated CodeMirror editor implementations are merged into a shared `CodeEditorModal` component.
- The in-app profile editor's content endpoints (`GET/PUT /sash/profiles/:id/content`) are now registered in the daemon routing table; previously the handler existed but the router returned 404 before the request reached it.

- WebUI polish: redundant RULE/current badges removed from the proxy pane and profile/node cards (the selection stripe already marks them), the group latency-test icon spins a loader instead of the lightning bolt, the Rules table is centered with column dividers and scrolls instead of paginating, and scrollbars are thin overlays that fade in while scrolling and hide when idle (including Firefox via `scrollbar-color`).
- Overview general pane: the identity header now carries version and PID, the mode buttons drop their heading, and system-proxy/LAN/TUN switches are a second row of mode-style toggle buttons (the TUN state text keeps its semantics); the port number input hides its native spinners, and the Overview restart button uses the same danger-outline warning style as Settings.
- The dark-theme Overview title now uses its intended light color: the scoped `:global()` override was being miscompiled, so `--general-title` moved into the shared theme variable blocks.
- WebUI polish: the off-state switch knob is neutral instead of red (state is now carried by the track color), Connections page pause/close buttons and connection tags use theme variables that adapt to the dark theme, the Logs page subtitle is localized, and small screens keep profile-card actions and the theme/language selectors in compact horizontal rows.
- Successful daemon health, status and proxy responses are now runtime-validated before CLI or WebUI state changes; malformed `200` payloads fail closed, and a failed WebUI initialization clears any stale per-boot session token.
- Slow Windows, macOS and GNOME proxy commands no longer block the daemon event loop. Health requests remain responsive while asynchronous status/proxy inspection is pending, and platform writes preserve their safety order.
- State-lock acquisition now treats disappearance between `lstat` and record read as a retryable missing observation instead of false corruption, with one shared decision path for synchronous and asynchronous callers.
- Core gateway routing no longer derives authentication from a parsed path but forwarding from a raw suffix. Query-only namespace roots, dot segments, encoded path data and WebSocket targets now use the same canonical representation without duplicated queries.
- Core and daemon child logs now use one private append-only descriptor helper that rejects non-regular paths, enforces POSIX `0600`, closes partial opens and cannot leak descriptors when spawn setup throws. Startup diagnostics include only bounded errors appended by the current attempt.
- Windows system-proxy ownership no longer fails on real `reg query` responses: the strict parser now accepts the flush-left subkey listings that follow a whole-key query, while still rejecting unrelated or malformed output.
- Windows system-proxy enable/restore no longer writes or verifies the legacy flat `AutoDetect` value. Windows rewrites it from the `DefaultConnectionSettings` blob on WinINet refreshes, so managing it made every enable fail verification and roll back; it is now observed but unmanaged, and excluded from ownership equivalence. PAC (`AutoConfigURL`) handling is unchanged.
- WebUI text and control contrast now meets WCAG AA in both themes: light-theme accent, selection, success, muted, info, danger and chart colors are deepened (white-on-accent text was ~3:1), dark-theme accent surfaces use dark text, and the off-state switch track keeps a >= 3:1 boundary against app backgrounds; `scripts/contrast-check.mjs` recomputes the ratios.
- The Logs page sizes its panel with flexbox instead of viewport arithmetic, eliminating the nested double scrollbar, and scrolls to the latest entry when the page opens.
- Proxy node cards no longer clip keyboard focus outlines, the profile quota bar exposes an accessible name, dialog/toast buttons declare `type="button"`, and network settings controls are disabled while the daemon is offline.
- WebUI core version display, TUN status badge and restart-with-confirmation logic now live in one shared composable instead of being copied across views; unused icons, types and exports were removed.
- Test subprocesses force loopback into `NO_PROXY`, preventing local HTTP fixtures from traversing a developer's configured proxy or live runtime.
- Package verification now rejects empty/missing UI output and forbidden source/test/user/secret/binary paths, installs the actual tarball, exercises its bin shims and resolves its installed UI; Windows force-termination identity revalidation is covered through injected signals instead of being skipped.
- `sash logs -f` now waits for delayed files, follows bounded appends across truncation and identity-changing rotation, and cleans up watchers/timers on SIGINT or SIGTERM; `-n` rejects non-canonical, fractional, prefixed and overflowing values.
- CLI status now preserves unknown daemon/Core/proxy/TUN values as `null`, exposes a versioned JSON observation contract, uses exit code 2 for incomplete reads, avoids success output for unresponsive daemons and limits TUN privilege guidance to verified runtime states; proxy status separates desired, daemon-applied and OS-observed values.
- WebUI now keeps daemon reachability, profile revisions and Core snapshot ownership independent: same-owner Core API failures preserve and mark stale data, new owners clear stale snapshots, stopped profile revisions still refresh, malformed stream frames are dropped and mixed-port drafts can be reverted/reset against committed settings.
- Release downloads now enforce one absolute budget across mirrors, redirects, headers and streaming bodies; continuously dripping responses cannot keep updates alive indefinitely.
- Core config reload now sends `force=true` in the upstream query contract instead of an ignored JSON field.
- Subscription redirect classification now handles IPv4-compatible/mapped/translated, NAT64, 6to4, ULA, link/site-local, multicast and documentation IPv6 ranges without overblocking unrelated public IPv4 `/16`s.
- OS proxy/process-inspection helpers now share the scrubbed child environment; Windows/macOS system tools use trusted absolute paths and Linux helper lookup ignores relative PATH entries.
- Durable rename/remove operations retry Windows sharing violations without deleting caller-owned sources, and startup restores an interrupted `.unlock-probe` or fails closed while preserving conflicting files.
- Profile and settings publications now recheck exact stored-content SHA-256 snapshots under the commit boundary, retry one settings preparation conflict, and reject stale fetches/errors instead of overwriting newer profile content.
- Profile/index reads now require bounded regular files, remote update intervals are bounded, and ID allocation avoids both metadata entries and orphan YAML files.
- Daemon JSON endpoints now reject malformed or non-object bodies with 400, oversized bodies with 413, and aborted streams without leaking TypeErrors or leaving parsers pending.
- Dashboard responses now deny framing through CSP and X-Frame-Options, preventing cross-origin UI redressing from driving authenticated local controls.
- WebSocket proxy ownership now starts before the upstream handshake, so a client disconnect aborts the pending Core request and transport instead of leaving an idle upstream stream.
- All HTTP requests entering the Core controller gateway now require daemon authentication, including GET/HEAD/OPTIONS, and browser mutations reject non-loopback Origins.
- Malformed HTTP and WebSocket request targets are rejected inside explicit daemon error boundaries instead of terminating sashd through an unhandled rejection.
- TUN state now reflects the Core's actual runtime `tun.enable`: online activation that remains inactive or unverified rolls settings/config/runtime back, while CLI and WebUI distinguish desired, active, inactive and unverified states and explain how to restart the whole Sash daemon with elevated privileges on each platform.
- WebUI normalizes an empty Core connection snapshot so Overview renders correctly with zero active connections.
- Controller status and system-proxy transitions now detect Core exit/replacement across asynchronous probes and release a just-applied proxy binding when ownership is lost.
- CLI stop now fails when daemon shutdown cannot be safely verified, and daemon-client shutdown errors are no longer discarded.
- Settings updates use immutable candidates and one shared online/offline service; validation rejects blank/control-character secrets and listener-port collisions, while failed runtime transitions restore prior settings/config/runtime state.
- Settings, Profile YAML, index and generated config publish through one fixed-role durable transaction; failed activations, missing-profile fetches, updates and deletes compensate immediately, while interrupted publication recovers on daemon or offline initialization.
- Profile request parsing, fetch, rendering and Core validation now run outside the short mutation lock; daemon and offline commits recheck profile identity/selection under the lock before publication.
- Profile index loading now rejects duplicate IDs, non-plain roots and unexpected root fields.
- Invalid unmanaged `config.yaml` migration candidates are left untouched and block migration instead of being silently replaced.
- System-proxy backends are split into focused platform modules; macOS empty fields and malformed Windows registry output now fail safely.
- System-proxy recovery persists a `restoring` phase so partial multi-field restoration can continue after a crash.
- Atomic state writes fsync the parent directory on POSIX after publication.
- Process termination now revalidates ownership before both graceful and force signals, and daemon shutdown verifies the current boot token in every ownership mode.
- WebUI traffic/log WebSockets now complete browser subprotocol negotiation while keeping private authentication protocols away from the Core.
- Release downloads now require the production host allowlist for both initial URLs and every redirect target.
- Failed Core updates restore both the previous binary and install record; updates performed while Core is stopped retain `.bak` until the next managed start passes health/version checks, then commit or roll back deterministically.
- Activating a missing/invalid local profile no longer silently keeps the previous config, and reload failures restore the previous active/config state.
- Changing `mixed-port` while system proxy is enabled now disables the old binding during restart and applies the new port afterward.
- Public daemon status/settings responses no longer expose controller or daemon secrets; unauthenticated mutation requests are rejected.
- Daemon bearer/boot-token headers are stripped before requests enter the core controller reverse proxy.
- WebSocket Core streams now require loopback Host/Origin validation and bearer/boot-token authentication; the private WebUI token subprotocol is removed upstream.
- Reverse-proxy path matching now rejects lookalike prefixes such as `/core/apiX`.
- Failed settings validation/Core restart restores previous settings, generated config and runtime where possible.
- Offline `sash proxy off` now persists the desired proxy state as disabled before OS cleanup.
- Corrupt `sash.json` and `profiles/index.json` files are rejected without being overwritten by defaults.
- Profile home-page metadata accepts only HTTP(S), and invalid provider container shapes are rejected during config validation.
- PID records now use atomic writes. Static dashboard streams handle read failures and support `HEAD`.
- `GET /ui` redirects to `/ui/` while preserving the query string, so relative dashboard assets resolve correctly.
- WebUI polling no longer overlaps, Settings polling no longer overwrites a dirty port input, and logs continue auto-scrolling after the 600-row cap.
- WebUI Core-owned snapshots and traffic are cleared when runtime ownership is lost; stopped polling skips Core endpoints and recovery/profile revisions refresh configs, proxies, rules, connections and profiles once.
- System proxy disable remains available for desired/applied/OS-observed recovery while Core is stopped, while enable requires a healthy Core and actions follow the switch target state.
- Stale runtime/profile/mode/proxy responses can no longer overwrite newer intent; same-domain controls are disabled during mutations, failed single-profile updates refresh persisted errors, and committed TUN/LAN toggles update immediately.
- Manual latency results survive ordinary proxy polling and are cleared only when Core/profile ownership changes; traffic WebSockets stop with unavailable sessions/runtime and reset stale rates on disconnect.
- Confirm dialogs no longer leave older Promises pending; Escape and route changes cancel the active dialog.
- Empty `204 No Content` responses are handled through typed void requests instead of JSON parsing/casts.
- A late exit event from a replaced core process no longer clears the new child handle or PID record.
- Concurrent daemon starts now converge on one singleton; stale PID metadata no longer authorizes replacement or deletion of a live owner.
- Failed Core/daemon termination preserves ownership records, and corrupt PID/lock records fail closed.
- System-proxy shutdown no longer destroys a user's prior proxy/PAC configuration or overwrites third-party changes made after takeover.
- Windows proxy refresh uses the correct WinINet refresh option; GNOME `uint16` ports and automatic mode are parsed correctly.
- Release downloads enforce HTTPS, redirect host boundaries, backpressure and compressed-size limits; ZIP extraction is streamed with a hard output cap.
- Core version checks use exact tokens instead of substring matching, and controller readiness requires a non-empty version across consecutive probes.
- Core update rollback slots remain available until daemon/runtime restoration succeeds; malformed install metadata and backup-only mismatch states are rejected before execution.
- Core updates no longer discard managed profile/config snapshots before the executable transaction is durable. Crash recovery rolls managed state back before binary/install metadata and keeps both journals when either side cannot be restored.
- `sash update --force` now journals malformed binary/install entries before moving them to fixed quarantine paths. Partial quarantine and restoration resume safely, while missing or unowned repair backups fail closed.
- Core startup fails closed when executable and install metadata are missing, malformed or inconsistent, with an explicit `sash update --force` repair path.
- npm upgrade and browser-launch children now receive the same scrubbed environment as managed runtime children.
