# hypernotification — Plan (built 0.1.0)

Status: **core 0.1.0 implemented; M9–M10 Linux helper complete; M10a platform adapter +
native Windows helper implemented with the confirmed WinRT toast method using built-in Windows
PowerShell's AppUserModelID (no shortcut); Windows popup is tested on real Windows and working,
Windows login startup is tested on real Windows and passed (after signing back in, the popup
appeared without running `install` again), Linux popup on WSL2 failed (notification service did
not start) and Linux desktop popup/login startup are not tested on a real desktop, and macOS M10b
is implemented with fake-runner tests only and not tested on a real Mac; **M10c awaiting user
approval**. Version remains **0.1.0**; not published and not bumped.
All core milestones M1–M8 and extension milestones M9–M10 are complete for Linux. M10a adds the
platform adapter abstraction and native Windows adapter; the full Brittle suite passes (75/75
tests, 879/879 asserts) on the Linux host against the local loopback HyperDHT testnet plus
isolated Linux and fake Windows command-runner tests. A manual real-Windows test of the earlier
WinForms `NotifyIcon.ShowBalloonTip` popup and a custom shortcut/AUMID WinRT toast both ran
without error and showed no popup, so both were rejected. A WinRT toast using the built-in
Windows PowerShell AppUserModelID `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`
was implemented in the helper with no shortcut creation; Windows popup is tested on real Windows
and working, and Windows login startup is tested on real Windows and passed (after signing back
in, the popup appeared without running `install` again). M10b (macOS helper) is **implemented**
with fake `osascript`/`launchctl` runner tests on the Linux host and is **not tested on a real Mac**;
M10c (cross-platform GitHub Actions plus README test-status separation) remains **proposed and not
implemented**; M11 optional mobile blind-push stays in the plan for later and is deferred until
after M10a–M10c are approved and complete. M12 (per-app helper identity with `--app-id`,
`--app-name`, `--icon`, isolated per-app config/storage/PID/startup, and Windows custom popup
identity via `HKCU\Software\Classes\AppUserModelId\<id>` `DisplayName`/`IconUri` while keeping
the current built-in PowerShell popup as fallback) is **implemented** after approval (real-Windows registry test showed the custom name/icon toast);
the user then tested two apps with custom identity on real Windows and it worked, so the full
two-app helper flow is verified on real Windows. Simple app-facing helper calls
(`helper.enable`, `helper.disable`, `helper.status`), Electron `ELECTRON_RUN_AS_NODE` daemon
startup (fake-runner tests only, not tested in a real Electron app) and `USAGE.md` are added in
the current review round. Work proceeds one milestone at a time and stops for review after each.

Current real-OS verification status:
- Windows popup: tested on real Windows, working.
- Windows login startup: tested on real Windows, passed (after signing back in, the popup
  appeared without running `install` again).
- Windows custom app name/icon: registry method (`DisplayName` + `IconUri` PNG under
  `HKCU\Software\Classes\AppUserModelId\<id>`) tested on real Windows by the user; toast showed
  the custom icon.
- Windows two-app custom helper identity (M12): the user tested two apps with custom identity on
  real Windows and it worked; full two-app helper flow verified on real Windows.
- Linux popup on WSL2: failed (notification service did not start). Linux desktop popup and login
  startup: not tested on a real desktop.
- Packaged Electron apps: untested.
- macOS (M10b): implemented with fake `osascript`/`launchctl` runner tests on the Linux host; not
  tested on a real Mac (no real popup, LaunchAgent, or logout/login verification yet).

Target initial version: **0.1.0**. The version will not be bumped or published without approval.

Revision notes: CommonJS only; richer v1 notification format (`type`, `title`, `body`, `data`,
`priority`, package-added `id` and `time`); receiver type filters; local delivery ledger, local read
state, and read APIs; Electron desktop-popup example; explicit catch-up availability requirement.
The earlier title/body-only draft format is discarded and is **not** a supported v1 shape.

Extension revision (delivery while the app is closed): add an independent background helper for
the operating system that runs its own `Hypernotification` receiver in its own storage, keeps
running after the app quits, starts at login, shows native OS popups, and has
install/stop/status/uninstall commands. M9–M10 implement Linux (`systemd --user`,
`notify-send`); M10a adds automatic adapter selection and a **native Windows** adapter (no WSL
required; WSL2 is only the user's terminal). The **macOS** adapter (M10b) is implemented (fake
runner tests only, not tested on a real Mac); GitHub Actions coverage for all three (M10c) remains
planned. The app and helper must never open the same storage
together. Optional blind-push support for mobile (M11) remains a separate helper module and
guide using `blind-peering`, `blind-peer`, `blind-push`, and a dry-run `blind-push-gateway` on a
local testnet; no mobile credentials are stored in this repo.

Per-app identity revision (M12, **approved**): because `hypernotification` is a package used by
multiple apps, each app can identify one helper instance with a validated `app-id`, display
`app-name`, and local PNG `icon` so notifications show that app's own name/icon instead of the
shared `"Windows PowerShell"` identity. Each named app gets its own config, storage,
PID/process identity, and login-startup entry; omitted options keep the current single legacy
helper behavior exactly as it works now. On Windows, custom identity uses the confirmed registry
method: `HKCU\Software\Classes\AppUserModelId\<aumid>` values `DisplayName` and `IconUri` (PNG),
with `CreateToastNotifier(<aumid>)`. No shortcut is created. The current built-in Windows
PowerShell AUMID popup remains the fallback.

## 1. Goal and non-goals

### Goal

Build an npm package, `hypernotification`, that provides peer-to-peer notifications using
Hyperswarm, Corestore and Hypercore, usable from other projects in the same style as Hypercore:

- A **sender** owns a writable, signed, append-only Hypercore. Its 32-byte public key is the
  subscription key.
- A **receiver** opens that core read-only using the public key, discovers peers on Hyperswarm
  using the core's discovery key, and replicates the append-only log.
- Each notification is one Hypercore block in a versioned v1 JSON format.
- Receivers:
  - receive live notifications via the `'notification'` event,
  - can opt into specific notification `type`s,
  - catch up on notifications appended while they were offline when the sender or another peer
    with a copy of the missing blocks is online,
  - keep a **delivery ledger/cursor** locally so already-delivered notifications are not emitted
    again after a clean restart,
  - keep **read state** locally and separately from delivery, so delivered does not mean read,
  - can mark notifications read, count unread notifications, and list stored notifications.
- Works as **CommonJS** (`require`) in **Node.js**, **Bare**, and the **hello-pear-electron Bare
  worker**, without a central application server.
- Exposes `ready()`, `send(...)`, `listen()`, `markAsRead(id)`, `unreadCount()`, `list(...)`,
  `close()`, `key`, and the `'notification'` event.
- Validates input and reports operational errors predictably.

Storage is local and persistent for both sender and receiver, so restarting the sender keeps the
same key and history, and restarting a receiver keeps downloaded blocks, delivery progress, and
read state.

Extension goal (delivery while the app is closed):

- Provide a separate background helper for **Linux, Windows, and macOS** so a receiver keeps
  listening and shows native desktop popups after the app quits. Windows must run natively
  (popups and login startup without WSL); WSL2 is only the user's terminal, not a Windows
  dependency.
- The helper is a separate process with its **own receiver storage**; it never opens the app's
  storage, and the app never opens the helper's storage.
- Helper commands are the same on every OS: install, stop, status, uninstall. Installation
  registers a per-user native login startup: Linux `systemd --user` (`WantedBy=default.target`),
  Windows native per-user login startup (no WSL), and macOS LaunchAgent (`RunAtLoad`). It is
  never run on the user's machine or CI without explicit permission.
- Use one adapter per OS under `helper/platform/`, selected automatically from
  `process.platform`. `src/` and the core `Hypernotification` API remain unchanged.
- Allow multiple installed apps on one OS user account to each run an independent helper
  instance with its own validated `app-id`, display `app-name`, local `icon`, config, storage,
  PID/process identity, and login-startup entry, exposing the same options through the helper CLI
  and a Node-only helper code entrypoint (M12, approved). Omitted identity options keep the
  current legacy behavior and the current popup fallback.
- Add GitHub Actions tests for all three OSes (Ubuntu, Windows, macOS) using native runners and
  fake OS command/notifier injection so tests never open real popups or change startup settings.
- README must clearly separate what has been tested (automated CI, manual real-OS verification)
  from what has not been tested for each OS/flow.
- Optional mobile delivery (M11) stays in the plan for later and uses the blind-push stack
  (sender asks a blind peer to keep the core and forward a blind-push proof through a push
  gateway; receiver verifies/fetches through Hypercore). It must be testable on a local HyperDHT
  testnet with the gateway in `--dry-run` mode and must never require credentials in the
  repository.

### Non-goals (for 0.1.0 and this extension)

- No central server, account system, or package-hosted signaling service. Hyperswarm uses the
  public DHT bootstrap network by default for peer discovery.
- No old draft title/body-only notification shape. Version 1 is the new full shape described
  below; old stored notifications must remain readable from 0.1.0 onward.
- No confidentiality from holders of the public key. Notifications are stored as plaintext blocks
  in the core; anyone with the key can read/replicate it. Payload encryption is not included.
- No sender identity, display names, editing, deleting, expiry, read receipts sent to the sender,
  or delivery acknowledgements. Read state is local to each receiver device.
- No receiver-to-receiver messaging or multi-writer cores. One sender owns the writable core;
  receivers are read-only, although they can serve blocks they already have to other receivers.
- No guarantee of catch-up when neither the sender nor any peer holding the missing blocks is
  online. README will state this explicitly.
- No `markAsUnread`, delete, archive, or per-notification mute APIs in 0.1.0.
- No CLI binary or full Electron application packaging. Terminal sender/receiver examples and a
  hello-pear-electron-shaped Electron desktop-popup example are included.
- No ESM-only package contract. CommonJS `require` is the supported public loading path.
- No exactly-once guarantee across an abrupt process crash. Normal close/restart is duplicate-free;
  a crash between emitting a notification and saving its delivery record may replay that one
  notification on the next start (at-least-once across crashes). README will document this.
- No global package installs and no system-setting or startup changes made by this work itself.
  The helper installer commands are built and tested with fake OS runners, but running an
  installer on the user's real machine (including enabling Linux systemd login startup, Windows
  login startup, or a macOS LaunchAgent) requires the user's explicit permission.
- No tray app, menu bar app, packaged `.exe`/`.app` installer, code signing/notarization, admin
  elevation, Windows service, or WSL autostart task. M9–M10 Linux behavior is extended by the
  M10a native Windows adapter; Windows uses native Windows popups and login startup without WSL.
  macOS M10b must use native macOS notifications and login startup; confirm exact macOS
  mechanisms during M10b from available platform docs/tools; if an API/command cannot be
  confirmed, stop and ask instead of guessing.
- The helper does not share storage, IPC, or a receiver ledger with the app. Both may receive
  the same notification independently; de-duplicating popups against an open app is not part of
  this extension.
- No app-specific UI or business logic in `src/`. The helper is generic and lives under
  `helper/`; platform adapters stay under `helper/platform/`; mobile push support is optional
  and lives outside the core API. No OS-specific code is added to `src/` or the core entry.
- No hosted push service, bundled Firebase/APNs credentials, or real mobile device test in this
  repository. Mobile testing uses the local testnet and gateway dry-run mode; a real Firebase /
  APNs setup guide is documentation only. M11 is deferred until after cross-platform helper work.
- No automatic core API changes for the helper; if optional blind-push needs a small public hook,
  it is added as a non-breaking feature and documented before implementation. Per-app identity
  (M12) adds only a Node-only helper entrypoint/subpath and helper options; `require('hypernotification')`
  remains the unchanged core API and must not load helper/OS code.
- Windows custom app name/icon uses only the confirmed per-user registry method
  (`HKCU\Software\Classes\AppUserModelId\<aumid>` with `DisplayName` and `IconUri` PNG) and the
  existing WinRT toast script; no Start-menu shortcut or Windows App SDK dependency is added.
  The current built-in-PowerShell popup stays as fallback. Any other native/runtime dependency
  needs separate approval.
- No GitHub-hosted startup/popup side effects: CI and tests use temporary homes, injected fake
  OS command runners, and fake notifiers. They must not install startup entries, invoke real
  notification tools, or write outside temp directories.

## 2. Public API

The package is CommonJS, like Hypercore:

```js
const Hypernotification = require('hypernotification')
```

- Package metadata: `"type": "commonjs"` (or omitted, which also means CommonJS in Node and
  Bare), `"main": "index.js"`, and `"exports"` mapping `.` with `require`, `bare`, `node`, and
  `default` all to the same `./index.js` CommonJS entry.
- `module.exports = Hypernotification`.
- `src/` and `index.js` use `require`/`module.exports` only and no Node-only built-ins.
- Examples and tests are CommonJS as well.

### Constructor

```js
const instance = new Hypernotification(storage, options?)
```

- `storage` (required): a non-empty directory path string (or a Corestore-compatible storage
  object) used for persistent local data. The package does not create a nested project folder.
- `options` (optional object):
  - `key`: receiver subscription key. Accepts a 64-character hex string or a 32-byte
    `Uint8Array`/`Buffer`. When omitted, the instance is a sender and opens/creates the writable
    named core in `storage`.
  - `types`: receiver-only type filter. Optional array of up to 128 valid type strings (same type
    syntax as `send()`); duplicates are removed. When omitted, the receiver accepts all types;
    `[]` accepts none. On a sender with `key` omitted, supplying `types` rejects with
    `INVALID_TYPES`. The filter applies to notifications delivered from that point onward; see
    Section 3 for restart/type-change behavior.
  - `dht`: advanced/testing option: an existing HyperDHT-compatible node passed to Hyperswarm.
    When omitted, Hyperswarm creates its own DHT node using the public network defaults. The
    package owns and closes a supplied `dht` through `close()`, so callers should not share one
    instance between multiple Hypernotification instances.

Receiver instances are read-only for the notification core. Calling `send()` on a receiver rejects
with `NOT_WRITABLE`. Calling `markAsRead()`, `unreadCount()`, or `list()` on a sender rejects with
`NOT_RECEIVER`.

### Properties

- `key`: `null` before `ready()` resolves; afterwards the core's public key as a lowercase,
  64-character hex string. For a sender, reopening the same `storage` yields the same key. For a
  receiver, it is the normalized key supplied in `options.key`.

### Methods

#### `await instance.ready()`

- Opens the Corestore and notification Hypercore.
- Sender: opens/creates the named writable core.
- Receiver: opens the remote core read-only by `key` and opens/loads the local delivery
  ledger/cursor and local read-state ledger.
- Idempotent: repeated/concurrent calls share the same readiness operation.
- Does not start network discovery; call `listen()` for that.
- Rejects on invalid storage, invalid key/types, storage failure, corrupted local cursor/delivery
  ledger (`INVALID_CURSOR`), or corrupted read state (`INVALID_READ_STATE`).

#### `await instance.listen()`

- Requires `ready()` to have resolved first.
- Starts a Hyperswarm on `core.discoveryKey`:
  - sender: joins as server only (`server: true`, `client: false`), announces the topic, and
    awaits `discovery.flushed()`;
  - receiver: joins as both server and client (`server: true`, `client: true`) so it can discover
    peers and also serve blocks it already has to other receivers. It begins discovery/catch-up
    and catches up when any peer with the missing blocks is online.
- Replicates the Corestore over every accepted/swarm connection with
  `store.replicate(connection)`.
- Idempotent: repeated/concurrent calls share the same listen operation.
- For receivers, attach `'notification'`/`'warning'` listeners **before** calling `listen()` so
  initial catch-up events cannot be missed. Catch-up/delivery runs asynchronously after
  `listen()` starts.
- Rejects if not ready, already closed, or discovery cannot be started.

#### `await instance.send(input)`

Sender only. Requires `ready()` first. Does not require `listen()`; calling `listen()` is what
makes appended notifications reachable by receivers.

`input` is an object accepting exactly these fields:

| Field | Required | Rules / default |
| --- | --- | --- |
| `type` | yes | string, 1–64 UTF-8 bytes, no ASCII control characters, no leading/trailing whitespace |
| `title` | yes | string, 1–256 UTF-8 bytes, no ASCII control characters |
| `body` | no | string, 0–4096 UTF-8 bytes; default `''`; newlines allowed |
| `data` | no | small JSON object; default `{}`; rules in Section 3 |
| `priority` | no | `'low'`, `'normal'`, or `'high'`; default `'normal'` |

- `id` and `time` are added by the package. Caller-supplied `id`, `time`, unknown keys, arrays,
  missing fields, wrong types, or invalid values reject with `INVALID_NOTIFICATION` and append
  nothing.
- The package computes `id` from the sender key and next block index and generates `time` at send
  time, validates the complete canonical block, then appends it.
- Concurrent sends are serialized in call order so IDs/indices are ordered and unique.
- Resolves to the complete public notification object that was stored (including `id` and
  `time`, excluding format field `v`).
- Rejects with `INVALID_NOTIFICATION`, `NOT_READY`, `CLOSED`, or `NOT_WRITABLE`.

#### `await instance.markAsRead(id)`

Receiver only. Requires `ready()` first.

- `id` must be a string in this receiver core's ID format; invalid format or a different core
  prefix rejects with `INVALID_ID`.
- The notification must have been **delivered** to this receiver (valid, selected type, and
  already processed); otherwise rejects with `NOTIFICATION_NOT_FOUND`. Filtered-out, skipped,
  future, or foreign notifications are not markable.
- Appends the ID to the local read-state ledger and resolves only after the read state is durably
  saved. Idempotent: marking the same delivered ID again resolves without adding another record.
- Calling it synchronously from inside the `'notification'` handler for that notification works
  (the current notification is treated as delivered before the event fires).
- `markAsRead` only changes local read state. It does not move the delivery cursor, causes no
  events, and sends nothing to the sender.
- Rejects with `NOT_READY`, `CLOSED`, `NOT_RECEIVER`, `INVALID_ID`, or
  `NOTIFICATION_NOT_FOUND`.

#### `await instance.unreadCount()`

Receiver only. Requires `ready()` first. Returns a `Promise<number>`: count of delivered, valid,
type-selected notifications whose IDs are not in local read state. Delivered notifications are
unread by default; delivery does not mark them read. Filtered-out and skipped blocks are not
counted. No arguments. Rejects with `NOT_READY`, `CLOSED`, or `NOT_RECEIVER`.

#### `await instance.list(options?)`

Receiver only. Requires `ready()` first. Returns a `Promise` of an array of stored local
notifications, **newest first** (descending block index), each with local read status:

```js
{
  id,
  time,
  type,
  title,
  body,
  data,
  priority,
  read // boolean, from local read state
}
```

- `options` is optional: `{ type?, limit? }`; unknown keys reject with `INVALID_LIST_OPTIONS`.
  - `type`: optional valid type string. Results are limited to delivered notifications of that
    exact type, and within the receiver's selected `types`. A valid type not selected by this
    receiver returns `[]`.
  - `limit`: optional integer 1–500; default **50**. Values outside this range or non-integers
    reject with `INVALID_LIST_OPTIONS`.
- Only delivered notifications are listed. Skipped/filtered blocks from before the current
  filter or from invalid remote blocks never appear.
- Returned objects are fresh copies (safe for callers to mutate).
- Rejects with `NOT_READY`, `CLOSED`, `NOT_RECEIVER`, or `INVALID_LIST_OPTIONS`.

#### `await instance.close()`

- Idempotent, safe to call before/after `ready()` and concurrently with other calls.
- Stops discovery and replication, rejects pending externally initiated work, and aborts blocked
  remote reads.
- Already-accepted local state writes and the delivery record for any already-emitted
  notification are awaited before closing storage, so a clean close followed by restart does not
  re-emit it and does not lose a completed `markAsRead`.
- No `'notification'` events are emitted after close begins.
- Subsequent `send()`, `listen()`, `ready()`, `markAsRead()`, `unreadCount()`, and `list()` calls
  reject with `CLOSED`.
- Releases the swarm, DHT (when owned), cores and Corestore.

### Events

Event emitter methods (`.on`, `.once`, `.off`, etc.) come from `bare-events`, which mirrors
Node's `events` API and runs on Node.js and Bare.

- `'notification'` → `(notification)` where:
  ```js
  {
    id: 'a1b2…c3d4:0',                    // package-generated, e.g. keyHex + ':' + block index
    time: '2026-12-26T12:34:56.789Z',     // package-generated ISO 8601 UTC, sender clock
    type: 'build.finished',
    title: 'Build finished',
    body: 'All checks passed.',
    data: { branch: 'main' },
    priority: 'normal'
  }
  ```
  Emitted in block index order for each newly delivered valid block whose type is selected by the
  receiver. The sender does not emit its own sent notifications. No `read` field is included in
  the event.
- `'warning'` → `(warning)` where `warning` is `{ code, message, index }`. Used for non-fatal
  skipped blocks (malformed JSON, invalid v1 shape including old draft shape, bad ID/time/data,
  unsupported version, oversized block). Skipped blocks still advance the delivery ledger/cursor
  so one bad/unsupported block cannot wedge the stream; they are not delivered or markable.

### Errors

Operational failures reject promises with an `Error` carrying a stable `.code`:

- `INVALID_STORAGE`
- `INVALID_KEY`
- `INVALID_TYPES` (bad `types` filter, or `types` on a sender)
- `INVALID_NOTIFICATION` (bad `send()` input)
- `INVALID_LIST_OPTIONS`
- `INVALID_ID`
- `NOTIFICATION_NOT_FOUND`
- `INVALID_CURSOR` (corrupted local delivery ledger/cursor)
- `INVALID_READ_STATE` (corrupted local read-state ledger)
- `NOT_READY`
- `NOT_WRITABLE` (`send()` on a receiver)
- `NOT_RECEIVER` (read/list/unread APIs on a sender)
- `CLOSED`

Unexpected storage/network errors are propagated from `ready()`/`listen()` or contained during
background replication so they do not become unhandled exceptions. Malformed remote blocks are
reported through `'warning'`, never through `'notification'`.

### Usage examples

Sender:

```js
const Hypernotification = require('hypernotification')

async function main () {
  const sender = new Hypernotification('./data/sender')

  await sender.ready()
  await sender.listen()
  console.log('share this key:', sender.key)

  const notification = await sender.send({
    type: 'build.finished',
    title: 'Build finished',
    body: 'All checks passed.',
    data: { branch: 'main' },
    priority: 'high'
  })
  console.log('sent', notification.id, notification.time)

  await sender.close()
}

main()
```

Receiver (in another process, using a copy of the sender's key):

```js
const Hypernotification = require('hypernotification')

async function main () {
  const receiver = new Hypernotification('./data/receiver', {
    key: process.argv[2],              // 64-character hex key printed by the sender
    types: ['build.finished', 'chat']  // omit to receive all types; [] receives none
  })

  receiver.on('notification', (notification) => {
    console.log(notification.id, notification.type, notification.title, notification.body)
    // Delivered is unread until explicitly marked:
    // await receiver.markAsRead(notification.id)
  })
  receiver.on('warning', (warning) => {
    console.warn('skipped block:', warning)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('unread:', await receiver.unreadCount())
  console.log('recent:', await receiver.list({ type: 'build.finished', limit: 10 }))
  await receiver.markAsRead('a1b2…c3d4:0')

  // On shutdown:
  await receiver.close()
}

main()
```

Two-process terminal examples will live in `examples/sender.js` and `examples/receiver.js`; the
Electron desktop-popup example will live under `examples/electron/`.

## 2A. Background helper and optional mobile push (outside the core API)

The core `require('hypernotification')` API above is unchanged. OS-specific and mobile-specific
code lives in `helper/` (not in `src/`), uses the public core API, and is not required by apps
that only want in-process notifications.

### Background helper commands (M9–M10 Linux + M10a Windows; macOS in M10b)

```sh
# Install: creates helper config + storage, installs and starts the native per-user login startup
node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>]
node helper/cli.js stop
node helper/cli.js status
node helper/cli.js uninstall [--purge]
```

M12 additions (without these options the commands above stay exactly the same):
```sh
node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>] \
  --app-id <id> [--app-name <name>] [--icon <absolute-png-path>]
node helper/cli.js stop --app-id <id>
node helper/cli.js status --app-id <id>
node helper/cli.js uninstall --app-id <id> [--purge]
```

- `install` requires a receiver key and optionally a comma-separated list of notification types.
- `install` must not enable real startup or write outside the configured test/home directories
  during tests. It refuses a helper storage path equal to, inside, or containing `--app-storage`
  (and vice versa) with `HELPER_STORAGE_CONFLICT`.
- `stop` stops the user service without deleting config/storage.
- `status` reports service state (active/inactive/not-installed) and the configured key/storage
  summaries without printing secrets.
- `uninstall` stops/disables/removes the service and config; it preserves helper receiver storage
  unless `--purge` is supplied.
- **Linux paths:** config at
  `$XDG_CONFIG_HOME/hypernotification-helper/config.json` (default
  `~/.config/hypernotification-helper/config.json`), helper storage at
  `$XDG_DATA_HOME/hypernotification-helper/receiver` (default
  `~/.local/share/hypernotification-helper/receiver`), service unit at
  `$XDG_CONFIG_HOME/systemd/user/hypernotification-helper.service` (default
  `~/.config/systemd/user/hypernotification-helper.service`). `HYPERNOTIFICATION_HELPER_HOME`
  overrides the base directory for isolated tests.
- The Linux unit uses an absolute `node` executable, the absolute `helper/daemon.js` path, and
  quoted `ExecStart` arguments so spaces in the clone path work. `WantedBy=default.target` makes
  it start at user login once enabled. Tests use a fake `systemctl` runner; this plan's author
  does not run `install` on the user's real system.
- **Linux popup verification status:** Linux popup on WSL2 failed (notification service did not
  start). Not tested on a real Linux desktop.
- **Windows paths and mechanisms (M10a):** config at
  `%APPDATA%\hypernotification-helper\config.json`, helper storage at
  `%LOCALAPPDATA%\hypernotification-helper\receiver`, PID file at
  `%LOCALAPPDATA%\hypernotification-helper\helper.pid`, and per-user login startup in
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `HypernotificationHelper`.
  `HYPERNOTIFICATION_HELPER_HOME` maps isolated config/data under
  `<home>\AppData\Roaming\hypernotification-helper` and
  `<home>\AppData\Local\hypernotification-helper`. `reg.exe` Run-key operations with a
  260-character command-line limit and `taskkill.exe /PID <pid> /T /F` remain confirmed and
  unchanged. Windows uses no WSL, systemd, notify-send, or admin elevation.
  - **Popup mechanism status (implemented):** the earlier WinForms
    `NotifyIcon.ShowBalloonTip` popup and a custom per-user Start-menu shortcut/AUMID WinRT
    toast both ran without error but showed no popup in manual tests on the user's real Windows
    machine, so both were rejected. The implemented Windows popup path uses built-in Windows
    PowerShell 5.1 (`powershell.exe`) WinRT types and the built-in Windows PowerShell
    AppUserModelID
    `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`
    with **no shortcut creation**. Windows popup is tested on real Windows and working.
    `helper/platform/win32-notify.ps1` loads
    `Windows.UI.Notifications.ToastNotificationManager`,
    `Windows.UI.Notifications.ToastNotification`, and `Windows.Data.Xml.Dom.XmlDocument`, builds
    a `ToastGeneric` toast with title/body inserted as XML text nodes (`CreateTextNode`, so
    quotes, `<`, `&`, Unicode, and newlines are safe), and calls
    `CreateToastNotifier($appId).Show($toast)`. Title/body still come from the existing
    environment variables with the same fallbacks, no shell, and no shortcut file. Popups
    display as **"Windows PowerShell"**; a custom app name and icon (custom shortcut/AUMID or
    Windows App SDK `AppNotificationManager`, which requires a runtime dependency) is explicit
    future work. The notifier logs its Setting (PowerShell command, AppUserModelID, script path)
    and captures/logs PowerShell stderr; the script writes errors to stderr and exits non-zero,
    and failures remain `NOTIFY_FAILED`. `HYPERNOTIFICATION_POPUP_ICON` is still passed for
    compatibility but the current `ToastGeneric` toast does not change appearance by priority.
    - Requirements on the Windows machine: Windows 10/11 interactive user session with built-in
      Windows PowerShell 5.1; notifications enabled globally and for Windows PowerShell in
      Settings > System > Notifications; Focus Assist / Do Not Disturb / quiet hours not
      suppressing banners. The helper must run in the logged-in user session (Run-key startup
      does), not as a Windows service/Session 0.
    - **Windows verification status:** Windows popup is tested on real Windows and working.
      Windows login startup is tested on real Windows and passed: after signing back in, the
      popup appeared without running `install` again.
  - GitHub Actions CI/README test-status work for Windows remains M10c; do not claim real Windows
    verification from Linux-host fake tests.
- **macOS paths and mechanisms (M10b, implemented; not tested on a real Mac):** each platform
  adapter owns its config/data/startup paths under the user profile, with
  `HYPERNOTIFICATION_HELPER_HOME` retained as the isolated test override. `darwin` uses
  `~/Library/Application Support/hypernotification-helper/` and `~/Library/LaunchAgents/`,
  `/usr/bin/osascript display notification`, and modern `launchctl` (`bootstrap`/`bootout`/`print`
  with `gui/<uid>` targets). Custom Notification Center sender name/icon are not possible with
  `osascript`; `--app-name` is the subtitle and `--icon` is stored/copied but not displayed.

### Per-app helper identity and Windows name/icon (M12 — implemented, verified on real Windows)

This milestone is **implemented** after the user's real-Windows test confirmed that a toast with a
custom AppUserModelID displays the custom name/icon when the AUMID is registered under
`HKCU\Software\Classes\AppUserModelId\<id>` with `DisplayName` and `IconUri` (PNG). The user then
tested two apps with custom identity on real Windows and it worked. Implement test-first and stop
for review.

#### Scope and backward compatibility

- `install` accepts `--app-id`, `--app-name`, and `--icon`; the same options are available from
  code through a Node-only helper entrypoint. `stop`, `status`, and `uninstall` accept
  `--app-id`.
- With **none** of these options, every command, path, config shape, startup entry, PID behavior,
  output, and popup path keeps working exactly as now (legacy helper). In particular, the current
  built-in Windows PowerShell WinRT popup remains the default and fallback, and no identity
  registry key is created for legacy installs.
- An explicit `--app-id` selects a named, isolated helper instance. `--app-name` and `--icon`
  require `--app-id` and configure branding; if they are omitted, the instance is still isolated
  but uses the current popup fallback (`"Windows PowerShell"` on Windows). Omitted `--app-id` on
  `stop`/`status`/`uninstall` keeps operating on the legacy helper; `--app-id <id>` operates only
  on that named instance.
- Legacy installs and named instances are mutually isolated: installing, stopping, reinstalling,
  or uninstalling one named app must never alter another named app or the legacy config/storage/
  PID/startup entry. Uninstalling one app removes only its own files, startup entry, registry
  identity values/key, and copied icon; `--purge` removes only that app's storage.
- Do not change core `src/`, `index.js` behavior, the public core `Hypernotification` API, or
  version `0.1.0`. The helper is Node-only; do not add OS/helper code to core.

#### Code API (same options as CLI)

- Add a small Node-only public helper entrypoint `helper/index.js`, exposed as package subpath
  `require('hypernotification/helper')` via `package.json` `exports["./helper"]` (Node/Bare
  core loading paths stay unchanged and core `require('hypernotification')` must not load helper
  modules). It exports one function per command, accepting the same validated options as the
  CLI and forwarding adapter test seams in an optional second argument:

  ```js
  const helper = require('hypernotification/helper')

  await helper.install({
    key,
    types,          // optional
    appStorage,     // optional
    appId,          // optional; omitted keeps legacy instance
    appName,        // optional; requires appId
    icon            // optional absolute local PNG path; requires appId
  }, options?)
  await helper.stop({ appId }, options?)          // appId optional (legacy when omitted)
  await helper.status({ appId }, options?)        // appId optional
  await helper.uninstall({ appId, purge }, options?) // appId/purge optional
  ```

- Existing adapter methods keep their current call shapes where practical: `installHelper`
  accepts the identity fields in its install input; `stopHelper`, `getHelperStatus`, and
  `uninstallHelper` accept `appId` in their options object. Shared identity validation/path
  resolution is used by CLI and code so both produce identical errors and isolation.
- `status` output includes the app id/name and whether the custom identity or fallback popup is
  configured, without printing full keys or secrets. Keep existing legacy status output stable
  when no app id is supplied.

#### Per-app isolation paths and identifiers

Every named app (`appId` validated as below) gets distinct paths and startup identity; the
legacy paths/names are unchanged when `appId` is omitted.

- **Linux:**
  - config: `$XDG_CONFIG_HOME/hypernotification-helper/apps/<app-id>/config.json`
  - storage: `$XDG_DATA_HOME/hypernotification-helper/apps/<app-id>/receiver`
  - copied icon (when configured): `$XDG_DATA_HOME/hypernotification-helper/apps/<app-id>/icon.png`
  - systemd user unit: `$XDG_CONFIG_HOME/systemd/user/hypernotification-helper-<app-id>.service`
    (each app has its own unit; stop/status/uninstall target only that unit; systemd tracks the
    process rather than a helper PID file)
  - `HYPERNOTIFICATION_HELPER_HOME` override applies to the same per-app relative structure in
    isolated tests.
- **Windows:**
  - config: `%APPDATA%\hypernotification-helper\apps\<app-id>\config.json`
  - storage: `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\receiver`
  - PID: `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\helper.pid`
  - copied icon (when configured): `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\icon.png`
    so toast identity does not depend on the app's moving/deleted source file
  - `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value
    `HypernotificationHelper-<app-id>` (legacy value stays `HypernotificationHelper`), pointing to
    the per-app config path
  - custom identity (only when `appName` and/or `icon` is configured for a named app): per-app
    AUMID `Hypernotification.Helper.<app-id>` registered at
    `HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>` with
    `DisplayName` = validated `appName` when provided and `IconUri` = absolute copied PNG path
    when provided. No Start-menu shortcut is created. Uninstall removes only that app's registry
    values/key and copied icon.
  - `HYPERNOTIFICATION_HELPER_HOME` override maps isolated config/data under the same per-app
    subdirs.
- **macOS (M10b implemented; not tested on a real Mac):** per-app paths under
  `~/Library/Application Support/hypernotification-helper/apps/<app-id>/` and a unique LaunchAgent
  label `hypernotification-helper-<app-id>` per app id; `--app-name` is the notification subtitle
  and `--icon` is validated/copied but not displayed (osascript sender limitation).
- Config format remains `v: 1` with optional validated identity fields (`appId`, `appName`,
  `icon`); configs without them are legacy and continue to load. Unknown fields still reject.
  `appStorage` conflict checks still run per app; named apps must not resolve to the same config,
  storage, PID, unit/Run value, identity registry key, or shortcut paths.

#### Input validation (fail before writing files or changing startup)

- **`app-id`:** strict, lowercase ASCII allowlist suitable as a single path segment, systemd unit
  component, registry value suffix, and AUMID component: 1–64 characters, starts and ends with
  `[a-z0-9]`, interior `[a-z0-9-]`, no dots/underscores/uppercase/spaces/path separators/control
  chars. Reject Windows device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`)
  and reserve `default` for the legacy instance. Error code `INVALID_APP_ID`. This prevents path
  traversal, case-collision overwrites on Windows/macOS, registry/unit injection, and ambiguous
  legacy/named collisions.
- **`app-name`:** optional human-readable UTF-8 display name requiring `app-id`; reject
  non-strings, empty/whitespace-only, control/line-break/bidi-control characters, path separators
  and Windows filename-reserved characters (`< > : " / \ | ? *`), leading/trailing whitespace and
  trailing dots/spaces, reserved device names, and lengths over 64 UTF-8 bytes (enforced
  consistently in CLI/config/code). Error code `INVALID_APP_NAME`.
- **`icon`:** optional absolute local PNG file path requiring `app-id`; reject URLs, relative
  paths, empty strings, control/NUL characters, directories, missing/unreadable/empty files,
  non-`.png` extensions, bad PNG magic bytes, and files over 1 MiB. Copy the validated PNG into
  helper-owned per-app storage before use and store the copied absolute path in config. On Linux
  pass the copied absolute path to `notify-send` as an argument without a shell. On Windows use
  the copied absolute path as registry `IconUri`. Error code `INVALID_ICON`.
- CLI errors also reject duplicate/missing flag values and `--app-name`/`--icon` without
  `--app-id` as `INVALID_CLI_ARGS`; config loading validates the same identity rules and rejects
  partial/inconsistent identity fields with stable codes. No partial writes, startup changes, or
  process launches happen on validation failure. Tests include traversal/metacharacter/injection
  attempts, overlong values, reserved names, wrong path types, and legacy/no-option calls.

#### How Windows displays the app name and icon (official Microsoft docs + real result)

- Microsoft's Win32 desktop-toast documentation describes registering an AppUserModelID and
  calling `CreateToastNotifier(appID)` with the same ID:
  [How to enable desktop toast notifications through an AppUserModelID](https://learn.microsoft.com/en-us/windows/win32/shell/enable-desktop-toast-with-appusermodelid)
  and
  [Sending a toast notification from the desktop](https://learn.microsoft.com/en-us/windows/win32/shell/quickstart-sending-desktop-toast).
  AppUserModelID rules (`CompanyName.ProductName.SubProduct.VersionInformation`, max 128
  characters, no spaces) are documented at
  [Application User Model IDs](https://learn.microsoft.com/en-us/windows/win32/shell/appids) and
  [System.AppUserModel.ID](https://learn.microsoft.com/en-us/windows/win32/properties/props-system-appusermodel-id).
- For a desktop app, Windows 11's notification attribution area shows the app's name and icon
  configured by the shell; it cannot be overridden in the toast XML payload:
  [App notification content — Attribution area](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-content).
  The user's real-Windows test confirmed that registering `DisplayName` and `IconUri` (PNG)
  under `HKCU\Software\Classes\AppUserModelId\<id>` makes the toast show the custom name and
  icon. This is the approved Windows identity method; no Start-menu shortcut is required.
- Toast XML `appLogoOverride` only controls the visual-area logo and does not replace the shell
  attribution icon:
  [App notification content schema](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-schema)
  and
  [AppNotificationBuilder.SetAppLogoOverride](https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.windows.appnotifications.builder.appnotificationbuilder.setapplogooverride).
  It is not needed for this milestone.
- Windows App SDK `AppNotificationManager.Register` is an alternative that requires the Windows
  App SDK runtime/native dependency and is not used:
  [AppNotificationManager.Register](https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.windows.appnotifications.appnotificationmanager.register).

#### Why the earlier custom shortcut test likely showed nothing

The earlier custom per-user Start-menu shortcut + AUMID toast (`Hypernotification.ToastTest`)
printed "Toast sent" but displayed nothing. The shell requires a properly registered Start-menu
shortcut with `System.AppUserModel.ID` stored via `IShellLink`/`IPropertyStore`, plus matching
`CreateToastNotifier` AUMID and notification permissions; the standalone shortcut test was set
up before the registry method was confirmed. The confirmed working approach registers the
per-user `AppUserModelId` key directly (`DisplayName` + `IconUri` PNG) and sends the toast with
that AUMID, as validated on the user's real Windows laptop.

#### Windows identity implementation

- On `install` with a named app, validate/copy the PNG into helper-owned per-app storage before
  any registry/startup writes. For a custom identity (`appName` and/or `icon`), write the
  per-app AUMID key `HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>`
  using `reg.exe` with argument arrays (no shell): `DisplayName` (`REG_SZ`, validated appName)
  and/or `IconUri` (`REG_SZ`, absolute copied PNG path). Read back the values with `reg.exe query`
  and verify they match before considering identity ready; failure reports
  `POPUP_IDENTITY_FAILED` and rolls back the new registry key/icon/copy/startup/config as
  appropriate.
- Keep `helper/platform/win32-notify.ps1` as the popup engine. Pass the custom AUMID and a
  requirement flag through environment variables; the script uses the custom AUMID when present
  and falls back to the built-in Windows PowerShell AUMID
  `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`
  otherwise. Before showing a custom-identity toast, verify the registry key and `IconUri` file
  still exist; if missing or the toast script fails (spawn/non-zero/stderr), retry once with the
  built-in AUMID and log a `POPUP_IDENTITY_FALLBACK` warning without stopping the daemon.
  Legacy/no-identity behavior remains exactly the built-in AUMID path. An empty
  `ToastNotifier.Setting` value is not treated as a failure.
- Reinstalling the same app updates only its files/startup/registry identity; if identity is
  removed, delete only that app's identity registry key/icon. `uninstall` removes only that
  app's startup value, config, PID, identity registry key, and copied icon (and storage only
  with `--purge`); legacy uninstall remains unchanged.
- Tests use fake `reg.exe`/`taskkill.exe`/PowerShell/spawn/fs runners and temp homes; never
  create real registry keys/shortcuts, write real Run keys, show real toasts, or run install on
  the user's machine. Unit tests verify registry arguments/readback/escaping/no-shell, AUMID
  format, per-app paths/entries, fallback on custom failure/missing registry/icon, logging,
  rollback, and cleanup isolation.

#### Linux and macOS behavior for identity

- Linux `notify-send` supports `--app-name` and `--icon`; pass validated app name and copied
  absolute icon path as `spawn` arguments (no shell) when configured, and keep existing
  `notify-send` arguments/priority mapping unchanged when omitted. Tests use the fake notifier
  runner; do not claim real Linux desktop verification (WSL2 popup failed and real Linux desktop
  is untested).
- macOS (M10b implemented; not tested on a real Mac) honors the same app-id isolation paths and
  uses `/usr/bin/osascript display notification` plus per-app LaunchAgents; custom sender name/icon
  are not possible with osascript (see macOS behavior in README).

#### M12 tests, implementation order, and stop point

- Write failing tests first in `test/helper-identity.test.js` plus extensions to
  `helper-config`, `helper-service`, `helper-platform`, `helper-windows`, `helper-notifier`, and
  `helper-daemon` tests:
  - CLI parser/code API parity for `install --app-id/--app-name/--icon`, `stop/status/uninstall
    --app-id`; invalid/duplicate/missing args, name/icon without app-id, legacy commands unchanged.
  - Strict validation failures before any writes/commands (app-id traversal/reserved/uppercase/
    overlong/metacharacters, app-name control/path/filename/length, icon relative/missing/dir/
    unreadable/too-large/wrong-format), shared CLI/config/code behavior.
  - Legacy path/config/startup/PID/output and popup behavior unchanged; named app path/unit/Run
    value/PID isolation per app; two apps installed simultaneously, stop/status/uninstall/purge
    one leaves the other and legacy untouched; reinstall same app updates only itself and removes
    obsolete identity registry key/icon when configured identity is dropped.
  - Windows fake runner tests for custom identity registry args/readback/rollback/no-shell,
    custom AUMID popup env/XML escaping, fallback to built-in PowerShell AUMID on missing
    registry/icon or script/spawn/stderr failure with warning logging; Linux fake `notify-send`
    `--app-name`/`--icon` args and legacy args unchanged; daemon passes identity to notifier.
- Implement shared identity validation/config/path resolution, Node helper entrypoint/subpath,
  adapter isolation for Linux/Windows, Linux notifier identity args, and Windows registry
  identity + custom popup/fallback.
- Run the complete test suite after implementation and report exact tests/asserts; update
  `plan.md`, `README.md`, and `CHANGELOG.md` (Unreleased, version stays `0.1.0`) with CLI/code
  examples, isolation, validation, Windows registry identity docs and fallback, and tested vs
  untested status. Do not commit, push, publish, install on the user's real machine, or change
  startup settings without explicit approval. Stop for review after M12.

### Simple developer app API and USAGE.md (current round)

- Add `helper.enable({ key, appId, appName?, icon?, types?, appStorage? }, options?)`,
  `helper.disable({ appId?, purge? }, options?)`, and keep `helper.status({ appId? }, options?)`
  on `require('hypernotification/helper')`, built on the existing adapter functions (no duplicated
  helper logic):
  - `enable` validates props and the icon PNG before any write, starts one helper with login
    startup, is safe on every app start (unchanged options are a no-op; changed options restart
    the single helper while keeping receiver storage; stopped/inactive helpers are restarted).
  - `disable` stops that app's helper and removes config/startup; receiver storage is kept unless
    `purge: true`.
  - Clear `INVALID_ICON` messages include the path and say when the file is missing or not a
    valid PNG.
- Electron: when `process.versions.electron` is present, add `ELECTRON_RUN_AS_NODE=1` only to the
  daemon environment (Linux `Environment=`, macOS plist `EnvironmentVariables`, Windows generated
  PowerShell launcher for the `Run` value, and spawned daemon env) per Electron's official docs.
  If the app disables Electron's `runAsNode` fuse, Electron ignores it; callers can pass a real
  Node `nodePath` and unpacked `daemonPath`. Not tested in a real Electron app.
- `npm install` and importing the module must not enable startup or start a helper; only an
  explicit `enable`/`install` call does.
- Tests first in `test/helper-simple-api.test.js`; do not delete or weaken existing tests. No new
  dependencies; core `src/`, public core API, and version `0.1.0` unchanged.
- Add `USAGE.md` (simple English, linked from `README.md`, included in package `files`): install,
  sender code, receiver code, turning notifications on/off, table of every option (required,
  default, limits), Electron example, OS support table, common problems (key mismatch, icon
  errors, storage conflict, Linux/WSL2, macOS limitation, Electron fuse, Windows startup length,
  offline catch-up). Every example must match the real code/workflow.

### Helper daemon and notifier (M9)

- `helper/daemon.js` exports `startHelper(config, options?)` for tests/embedding and runs as a
  process via `node helper/daemon.js --config <path>` when launched by systemd.
- `startHelper` validates the helper config, opens `new Hypernotification(config.storage, {
  key: config.key, types? })` in **helper-owned storage only**, attaches `'notification'` and
  `'warning'` listeners, calls `ready()`/`listen()`, and returns a handle with `close()`.
- Tests inject a local testnet DHT factory and fake notifier; production uses the public DHT
  default and a platform-selected notifier (Linux `notify-send` in M9; Windows WinRT toast via
  built-in Windows PowerShell 5.1 and its built-in AppUserModelID in M10a; macOS adapter planned
  for M10b).
- Popups: summary = `notification.title`, body = `notification.body` (or `notification.type` when
  body is empty); Linux urgency maps `low → low`, `normal → normal`, `high → critical` and
  arguments are passed to `notify-send` without a shell. Missing/failing notifier or malformed
  remote blocks are logged/handled without crashing the daemon.
- Graceful `SIGTERM`/`SIGINT` closes the receiver, swarm, DHT, cores and Corestore. Because the
  helper has its own delivery ledger, restarting it does not replay old popups; missed
  notifications catch up while the sender or a copy-holding peer is online.

### Helper config format (v1)

```json
{
  "v": 1,
  "key": "<64-char sender public key>",
  "types": ["build.finished", "message"],
  "storage": "/home/user/.local/share/hypernotification-helper/receiver",
  "appStorage": "/home/user/app-data/hypernotification"
}
```

- `v` must be `1`; `key` is 64 hex characters; `types` is optional (same validation/limit as core:
  ≤128 valid type strings, deduplicated; omitted means all; `[]` means none); `storage` is a
  required absolute path; `appStorage` is optional but, when present, must be an absolute path
  that is not the same as, inside, or containing `storage`. Unknown fields reject with
  `INVALID_HELPER_CONFIG`.
- Config files written by the installer use mode `0600` on POSIX and restrictive per-user
  permissions on Windows (platform-appropriate, documented best effort). No Firebase/APNs
  credentials belong in helper config, repo files, or the helper storage.
- M12 keeps `v: 1` and adds optional validated `appId`, `appName`, and `icon` fields only for
  named app instances; configs without those fields remain the legacy helper. See the M12
  section above for validation, paths, and Windows identity details.

### Cross-platform helper extension (M10a + M10b adapters implemented; M10c awaiting approval)

M9–M10 were Linux-only (`helper/notifier.js` used `notify-send` and `helper/service.js` used
`systemd --user`). M10a refactors them behind a per-OS adapter contract and implements the
native Windows adapter; keep the same CLI commands, config v1 shape, storage-separation checks,
daemon behavior, and public core API on every OS. macOS (M10b) is implemented with fake-runner
tests only and is not tested on a real Mac.

- **Files:** add `helper/platform/index.js` (automatic selection from `process.platform`) plus
  `helper/platform/linux.js`, `helper/platform/win32.js`, and `helper/platform/darwin.js`.
  Shared config/daemon/CLI code selects the adapter automatically; unsupported platforms report
  a stable error rather than guessing. Tests can inject an adapter/platform and fake command
  runners/notifiers.
- **Linux adapter:** preserve M9–M10 behavior (`notify-send`, `systemd --user` unit, XDG paths,
  `WantedBy=default.target`, existing CLI output) and keep existing Linux tests passing.
- **Windows adapter (`win32`, M10a implemented):** native Windows Node process only; no WSL, no
  systemd, no `notify-send`, no shortcut. Uses built-in Windows PowerShell 5.1 WinRT
  `ToastNotificationManager` + `ToastNotification` + `ToastGeneric` XML with the built-in Windows
  PowerShell AppUserModelID (displayed as "Windows PowerShell"; custom app name/icon is future
  work), XML text nodes for safe title/body escaping, and logs the notifier setting and
  PowerShell stderr/failures. Registers per-user native Windows login startup through `HKCU` Run
  + `reg.exe` without admin elevation/system-wide changes. Uses Windows path rules (drive/UNC
  paths, separators, case-insensitive storage-conflict comparison) and user-profile
  config/data/startup paths with `HYPERNOTIFICATION_HELPER_HOME` override. Same
  install/stop/status/uninstall(+purge) semantics and no full key in output. Existing fake-command
  tests pass on the Linux host. Windows popup is tested on real Windows and working; Windows
  login startup is tested on real Windows and passed (after signing back in, the popup appeared
  without running `install` again). Linux popup on WSL2 failed (notification service did not
  start) and is not tested on a real Linux desktop.
- **macOS adapter (`darwin`, M10b implemented; not tested on a real Mac):** native macOS
  Notification Center popup via `/usr/bin/osascript display notification` and per-user LaunchAgent
  login startup (`RunAtLoad`) in `~/Library/LaunchAgents/`, using modern `launchctl`
  `bootstrap`/`bootout`/`print` with `gui/<uid>` targets (Apple's hosted `launchctl(1)` man page
  404s; user approved using modern commands and verifying with `man launchctl` on the Mac).
  User-profile config/data paths under `~/Library/Application Support/` with
  `HYPERNOTIFICATION_HELPER_HOME` override. Same command semantics, config v1, storage separation,
  status, and no-full-key output. Custom sender name/icon are not possible with osascript per Apple
  docs: `--app-name` is the subtitle, `--icon` is validated/copied but not displayed.
- **Safety:** popup/startup commands use argument arrays/fixed templates, never a shell; escape
  Windows command/startup quoting and macOS plist XML/paths correctly; handle titles/bodies with
  quotes, newlines, Unicode, and leading dashes. No credentials, no startup changes, and no real
  popup display in unit tests or CI.
- **CI:** add `.github/workflows/ci.yml` running the suite on `ubuntu-latest`, `windows-latest`,
  and `macos-latest` with Node versions within the `>=20` engine range. Tests run with temp homes
  and fake OS adapters/commands; no GitHub secrets and no real startup/popup side effects. Each
  native runner additionally verifies default adapter selection and safe `status` behavior when
  not installed.
- **README honesty:** add a per-OS tested vs. not-tested table covering automated CI coverage,
  fake-adapter tests, real desktop popup manual verification, and real login-startup
  install/verification. Do not mark a flow as tested until it has actually passed; clearly label
  real-OS popups/login startup not manually verified in CI.

### Optional mobile blind-push (M11 — deferred until after M10a–M10c)

- A thin optional module under `helper/blind-push/` (not loaded by `src/` or the default helper)
  connects `Hypernotification` sender/receiver usage to the Holepunch stack confirmed from
  `blind-push`, `blind-peering`, `blind-peer`, and `blind-push-gateway-cli` sources/docs:
  - sender: after appending, ask configured blind peer(s) to keep the notification core and send a
    notification proof via `blindPeering.sendNotification(...)`/saved `upgrade` length;
  - mobile receiver: receive the gateway push payload, call `blindPush.readNotification(...)`
    to verify/learn newer core state, then replicate/fetch the block through the normal receiver.
- Covered by a local testnet test with a local blind peer and a `blind-push-gateway run --dry-run`
  process/config; no public network or real FCM/APNs delivery is required.
- Setup guide `docs/MOBILE_PUSH.md` documents Firebase service-account config, APNs key/topic
  fields, gateway config, sender/receiver wiring, credential/permission hygiene, and dry-run
  verification. Exact CLI/config fields are taken only from the listed repos/docs and installed
  package sources when M11 starts; if an API cannot be confirmed, work stops and asks.
- **Status:** deferred; do not start M11 until M10a–M10c are approved and complete.

## 3. Data format (v1)

- Storage: one notification per Hypercore block in a single core.
- Encoding: UTF-8 JSON, canonical top-level field order, no trailing whitespace/newline:

  ```json
  {"v":1,"id":"<64-char-sender-key-hex>:0","time":"2026-12-26T12:34:56.789Z","type":"build.finished","title":"Build finished","body":"All checks passed.","data":{"branch":"main"},"priority":"high"}
  ```

- Fields (all always present in a stored v1 block; defaults are filled by `send()`):

  | Field | Stored type | Rules |
  | --- | --- | --- |
  | `v` | integer | exactly `1` |
  | `id` | string | package-generated: `<core public key lowercase hex>:<zero-based block index>`; exact match with current core key and block index required; max 81 bytes; canonical decimal index (no leading zeros except `0`) |
  | `time` | string | package-generated ISO 8601 UTC with milliseconds, `YYYY-MM-DDTHH:mm:ss.sssZ` (24 chars); validated as a real calendar timestamp; informational sender wall clock, not trusted for ordering |
  | `type` | string | required; 1–64 UTF-8 bytes; no ASCII control characters; no leading/trailing whitespace |
  | `title` | string | required; 1–256 UTF-8 bytes; no ASCII control characters |
  | `body` | string | optional on send, stored as `''` if omitted; 0–4096 UTF-8 bytes; newlines/Unicode allowed |
  | `data` | JSON object | optional on send, stored as `{}` if omitted; top-level plain JSON object; compact serialized UTF-8 size ≤ **2048 bytes**; nesting depth ≤ **8**; values limited to JSON strings, finite numbers, booleans, `null`, arrays, and plain objects; no cycles, `undefined`, functions, symbols, BigInt, non-finite numbers, sparse arrays, or non-plain objects; keys `__proto__`, `constructor`, and `prototype` rejected at any depth |
  | `priority` | string | optional on send, stored as `'normal'` if omitted; one of `'low'`, `'normal'`, `'high'` |

- Ordering/identity: the block index orders notifications and forms the suffix of `id`; `time` is
  display metadata only. IDs are unique per sender core; core key prefix makes them globally
  unique across senders.
- Total encoded block size limit: **16384 bytes (16 KiB)**, checked after canonical encoding on
  send and before JSON parsing on receive. JSON escaping counts toward this hard limit (so a
  field within its per-field byte limit can still be rejected if the encoded block exceeds 16
  KiB).
- Input to `send()` must be a plain object with only `type`, `title`, `body`, `data`, `priority`.
  The package fills defaults, generates `id` and `time`, then validates the complete block.
- Version 1 decoding requires exact keys `v`, `id`, `time`, `type`, `title`, `body`, `data`,
  `priority` with the rules above; the old title/body-only draft shape is invalid and skipped
  with a warning.
- Version 1 fixture blocks kept in tests use this full shape to guard future readability.

### Delivery cursor/ledger (separate from read state)

- A receiver keeps a dedicated **local writable Corestore delivery core** in its storage.
- For every processed source block, it appends a small internal versioned record containing the
  source block index and either the delivered notification ID or `null` if the block was skipped
  or filtered out. The last record is the **delivery cursor**; an empty ledger starts at `-1`.
- The ledger records which blocks were actually delivered under the receiver's `types` filter at
  processing time. Therefore:
  - filtered-out valid blocks advance the cursor but are not delivered,
  - changing `types` on restart affects only blocks processed after restart; earlier filtered
    blocks do not retroactively become delivered/listed/markable (use fresh receiver storage to
    replay history under a new filter),
  - skipped malformed/unsupported blocks advance the cursor but are never delivered.
- Cursor/ledger integrity is strict. A malformed record, non-sequential index, malformed ID, or
  invalid structure rejects `ready()` with `INVALID_CURSOR` instead of silently replaying or
  skipping history.
- Processing is sequential and single-flight: fetch block at `cursor + 1`, decode/validate,
  decide selected type, update in-memory delivery state for that block, emit `'notification'` if
  delivered (or `'warning'` if skipped), persist the delivery record, then continue. The
  in-memory delivered view is updated before the event fires, so `markAsRead()` called from the
  event handler works. Already-persisted delivered blocks are not emitted again after a clean
  restart.
- Offline catch-up uses the same loop: when a receiver starts or reconnects and learns a newer
  core length, it drains from `cursor + 1` through the latest block.

### Read state (local to each receiver device)

- A receiver also keeps a separate **local writable Corestore read-state core** in its storage.
  Each `markAsRead(id)` appends a small internal versioned record containing the delivered ID;
  duplicates are suppressed. On `ready()`, records are replayed into an in-memory read-ID set.
- Read state is never stored in the notification core, never replicated as a notification, and
  never sent to the sender. Different receivers have independent read state.
- Delivery does not write to read state. A newly delivered notification is unread by default
  until `markAsRead(id)` succeeds. `unreadCount()` and `list().read` combine delivery records
  with the read-ID set at query time.
- Corrupted read-state records reject `ready()` with `INVALID_READ_STATE`.
- `markAsRead()` persists before resolving. `close()` waits for already-accepted read/delivery
  writes. Clean restart preserves both delivery progress and read/unread status.
- Crash semantics remain at-least-once for delivery as stated in non-goals; read state is
  idempotent by ID.

## 4. Folder structure

Everything lives directly in the current `hypernotification` folder (no nested
`hypernotification/` folder):

```text
.
├── package.json
├── package-lock.json
├── index.js                      # CommonJS entry: module.exports = Hypernotification
├── src/
│   ├── hypernotification.js      # lifecycle, swarm, replication, delivery/read APIs
│   ├── format.js                 # v1 encode/decode + validation + data validation
│   ├── state.js                  # local delivery ledger/cursor + read-state helpers
│   ├── constants.js              # limits, version, core/state names
│   └── errors.js                 # error helper with stable codes
├── .github/
│   └── workflows/
│       └── ci.yml                # GitHub Actions matrix: ubuntu/windows/macos (M10c)
├── helper/                       # separate from core src/; OS helper + optional mobile support
│   ├── index.js                  # Node-only public helper API (M12; same options as CLI)
│   ├── config.js                 # helper config validation + storage-conflict checks
│   ├── notifier.js               # Linux notify-send popup adapter (moved behind platform adapter)
│   ├── daemon.js                 # startHelper() + daemon process entry (M9)
│   ├── service.js                # current Linux service implementation (M10; moved behind adapter)
│   ├── cli.js                    # same helper commands on all OSes (M10, M10a–M10b; M12 identity flags)
│   ├── platform/
│   │   ├── index.js              # automatic adapter selection from process.platform (M10a)
│   │   ├── linux.js              # notify-send + systemd --user adapter (M10a)
│   │   ├── win32.js              # native Windows popup + login startup adapter (M10a)
│   │   ├── win32-notify.ps1      # WinRT ToastGeneric popup script (M10a; M12 custom AUMID/fallback)
│   │   └── darwin.js             # macOS Notification Center + LaunchAgent adapter (M10b)
│   └── blind-push/               # optional mobile module (M11, deferred; not loaded by default)
├── docs/
│   └── MOBILE_PUSH.md            # Firebase/APNs + dry-run gateway setup guide (M11)
├── test/
│   ├── helpers/
│   │   ├── testnet.js            # local loopback HyperDHT bootstrapper + temp DHT nodes
│   │   └── temp.js               # temp storage dirs + cleanup
│   ├── fixtures/
│   │   └── v1-blocks.json        # stored full-shape v1 fixture blocks
│   ├── format.test.js
│   ├── validation.test.js
│   ├── send-receive.test.js
│   ├── type-filter.test.js
│   ├── offline-catchup.test.js
│   ├── restart.test.js
│   ├── several-receivers.test.js # includes sender-offline peer-copy catch-up
│   ├── read-state.test.js
│   ├── malformed-remote.test.js
│   ├── shutdown.test.js
│   ├── helper-config.test.js     # M9 config + storage separation
│   ├── helper-notifier.test.js   # M9 Linux notify-send args/error containment
│   ├── helper-daemon.test.js     # M9 local testnet, app-closed delivery, restart, close
│   ├── helper-service.test.js    # M10 Linux fake systemd install/stop/status/uninstall
│   ├── helper-platform.test.js   # M10a automatic adapter selection + shared contract
│   ├── helper-windows.test.js    # M10a native Windows fake popup/startup lifecycle
│   ├── helper-identity.test.js   # M12 per-app identity/CLI+code parity/isolation
│   ├── helper-macos.test.js      # M10b native macOS fake popup/LaunchAgent lifecycle
│   └── blind-push-local.test.js  # M11 deferred local testnet + dry-run gateway
├── examples/
│   ├── sender.js                 # CJS: prints key, sends each typed line
│   ├── receiver.js               # CJS: receiver.js <key> [types...]
│   └── electron/
│       ├── README.md             # run/integrate in hello-pear-electron
│       ├── workers/main.js       # Bare worker (CJS require('hypernotification'))
│       ├── electron/main.js      # Electron main: desktop popup via Notification
│       ├── electron/preload.js   # bridge additions
│       ├── renderer/index.html
│       └── renderer/app.js       # in-app list/toast, mark-read action
├── plan.md
├── README.md
├── CHANGELOG.md
└── .gitignore
```

`package.json` will have `"files"` restricting the published package to runtime files, examples,
and documentation; tests/dev helpers will not ship. The Electron example is illustrative
hello-pear-electron integration code and does not add Electron/Pear app-packaging dependencies
to this package.

## 5. Dependencies and runtime support

Reference APIs confirmed in Pear docs (Hyperswarm/Corestore/Hypercore/HyperDHT references and
guides, Bare module/export/CommonJS notes, and the hello-pear-electron worker/IPC guide) before
implementation. Exact installed versions will be locked in `package-lock.json`; every runtime
dependency must load through `require()` in CommonJS on Node and Bare.

Runtime dependencies:

- `hyperswarm`: topic discovery, encrypted peer connections, server/client topic joins.
- `corestore`: local multi-core storage, named writable core, keyed read-only core, local state
  cores, and `store.replicate(connection)` over swarm sockets.
- `hypercore`: append-only authenticated log API (also a direct dependency because it is part of
  the package's data model).
- `bare-events`: cross-runtime EventEmitter API.
- `b4a`: cross-runtime Buffer/byte helpers for keys and block bytes.

Development dependencies:

- `brittle`: test runner.
- `hyperdht`: local loopback bootstrap node and per-instance DHT nodes for tests.

Extension dependencies (M9–M11):

- Helper (M9–M10 Linux): **no new npm dependencies**. Uses Node built-ins in `helper/` only
  (`node:fs`, `node:path`, `node:child_process`, `node:os`) plus the public core package API.
  Host commands used at runtime: `systemctl --user` and `notify-send` (confirmed installed on
  this laptop's Ubuntu 24.04 WSL2 session; both are pre-existing OS tools, not installed by
  this work). Tests inject fakes and never invoke the real service manager.
- Cross-platform helper (M10a–M10b): prefer **no new npm dependencies**; use Node built-ins and
  confirmed OS-native tools/mechanisms on Windows and macOS (Windows native notifications/login
  startup without WSL; macOS Notification Center/LaunchAgent). Exact mechanisms/commands must be
  confirmed from available platform docs/tools before coding; if a new dependency is truly
  required, stop and ask before adding it. Tests and CI inject fake command runners/notifiers and
  never touch real startup entries or show real popups. `src/` and core runtime dependencies
  remain unchanged.
- Per-app identity (M12): no new npm dependencies. Uses the same Node built-ins and platform
  adapters; Windows custom name/icon uses built-in `reg.exe` per-user `AppUserModelId` registry
  values (`DisplayName` + `IconUri` PNG) and Windows PowerShell 5.1 WinRT toast. Windows App SDK
  `AppNotificationManager` or any native/runtime dependency requires separate user approval and
  is not part of this milestone.
- CI (M10c): GitHub Actions workflow uses GitHub-hosted `ubuntu-latest`, `windows-latest`, and
  `macos-latest` runners with Node versions supported by `engines.node >= 20`; no secrets, no
  global installs, and no real service/startup/notification side effects.
- Optional mobile blind-push (M11, deferred): dependencies and versions must be confirmed from
  the four listed repos/docs and installed package sources before adding; they are optional and
  must not be required by `src/`, the default helper, or existing tests. No global installs, no
  credentials, and no version bump without approval.

Runtime compatibility:

- **Node.js**: CommonJS package, target `node >= 20`; examples/tests use `require`.
- **Bare**: same CommonJS entry via `require`; root package has no `"type": "module"`; exports
  conditions resolve `.` to the same runtime-neutral `./index.js`; no `node:*` imports in `src/`
  or `index.js`.
- **hello-pear-electron worker**: worker is CommonJS and runs in Bare; `require('hypernotification')`
  resolves directly. The Electron example's worker consumes the package there and sends message
  data to the Electron main process over the template's FramedStream pipe.
- Terminal examples use Node CommonJS with `node:readline`/`process.argv` and README shows
  `node examples/...` commands.
- Tests run with Brittle on Node on Linux, Windows, and macOS via GitHub Actions (M10c). A
  CommonJS-load test runs in the suite. If a `bare` runtime binary is already available, an
  optional Bare smoke test of require/ready/close is run; no global installation will be
  performed. The Electron example is checked through a worker/import smoke path and documented
  manual template run; Electron itself is not installed globally. Platform-specific helper tests
  use injected platform/adapter and fake command runners so they can run on every host OS without
  real popups/startup changes.

## 6. Security limits and resilience

- **Input validation before append**: strict plain-object shape, exact allowed keys, required
  type/title, optional body/data/priority defaults, UTF-8 byte limits, control-character/trim
  rules for type/title, JSON-object rules for data, encoded-block limit. Invalid `send()` appends
  nothing. Caller-supplied ID/time rejected.
- **Remote block validation**: skip blocks larger than 16384 bytes before parsing; `JSON.parse`
  guarded by try/catch; validate exact v1 keys, version, ID expected from core key+index, time
  format/calendar validity, type/title/body limits, priority enum, data object rules/size/depth.
  Never execute or merge remote content; construct fresh notification objects containing only
  the public fields. No prototype-polluting keys in `data`.
- **Type filter validation**: `types` array max 128 entries; each type valid; duplicates removed;
  sender `types` rejected. Filtered blocks are recorded as not delivered and cannot be marked
  read.
- **Read-state limits**: `list` limit 1–500 (default 50); read/delivery state records strictly
  parsed and versioned; corrupted state fails `ready()` closed. `markAsRead` only accepts
  delivered IDs from this core.
- **No invalid event**: only validated, selected blocks emit `'notification'`; invalid/skipped or
  unselected blocks emit no notification and are never counted unread/listed.
- **Bounded work/memory**: one block fetched and decoded at a time; no unbounded in-memory queue
  of the whole log; sequential single-flight drain; `list` bounded by limit; stop immediately
  when closing.
- **Authentication/integrity**: receivers open the notification core read-only by key, so
  Hypercore verifies block signatures and log structure. Only the holder of the sender's writable
  storage/secret can append. Hyperswarm sockets are encrypted; discovery topics use
  `core.discoveryKey`, not the read key. Receivers cannot append to the notification core; they
  can only upload blocks they already have for signature-verified replication.
- **Device-local state**: delivery ledger/cursor and read state live in separate local writable
  cores; they are not part of the subscription key and are not shared as notification content.
  Read state is not sent to the sender.
- **Shutdown safety**: idempotent close; abort pending reads/network; await already-accepted
  delivery/read state writes and the delivery record for an already-emitted notification; remove
  listeners; reject post-close operations (including read APIs); no events after close begins.
- **Error containment**: attach socket/swarm connection error handlers so peer churn does not
  become unhandled errors; propagate startup/storage failures to callers.
- **Helper isolation**: helper config is a strict v1 JSON shape; key must be 64 hex chars; types
  follow core limits (≤128); `storage` must be absolute for the selected OS; helper storage and
  app storage must not be equal or nested in either direction (`HELPER_STORAGE_CONFLICT`),
  including Windows case-insensitive drive/UNC path comparison and separator normalization. The
  helper never reads or writes app storage. Config written by the installer uses mode `0600` on
  POSIX and restrictive per-user permissions on Windows (documented best effort).
- **Helper process safety**: popups use `spawn`/`execFile` argument arrays without a shell on
  every OS; Windows command/startup quoting and macOS plist XML/path escaping are generated from
  fixed templates with proper escaping, not arbitrary shell input. Notification title/body are
  already bounded by core validation (title ≤256 bytes, body ≤4096 bytes). Popup failures and
  warnings are contained and logged, never crash the receiver loop. Linux service unit paths are
  quoted and generated from fixed templates; `stop`/`uninstall` only target the package's own
  service/startup entry on each OS.
- **Per-app identity safety (M12):** `app-id` is validated against a strict lowercase
  allowlist (no path traversal/separators/control chars, reserved Windows device names and legacy
  `default` rejected) before constructing per-app paths, unit names, registry value names,
  AppUserModelIDs, or Run-key value names. `app-name` rejects control/bidi chars and
  path/filename-reserved characters; `icon` must be an absolute, existing, readable, non-empty
  local PNG file within a size limit, copied into helper-owned per-app storage before use; no
  URLs, relative paths, or remote images. Validation failures occur before writes/startup/process
  changes. Named instances' config/storage/PID/startup/identity cleanup is scoped strictly to
  their own validated paths; two apps and the legacy helper must never overwrite or remove each
  other. Custom Windows identity verifies registry values readback and falls back to the
  built-in PowerShell AUMID toast on failure/missing registry or icon with a logged warning; all
  tests use fake runners/temp homes and never create real registry keys or show popups.
- **Secrets and startup**: no credentials in repo, config, logs, or storage; no automatic
  install/startup/linger/Windows-login/macOS-LaunchAgent changes are run by the implementer. No
  test or CI job may show real popups or install real startup entries. The mobile gateway guide
  requires service-account/APNs files outside git with restrictive permissions and uses dry-run
  by default for local tests.
- **Documented limitations**: plaintext payloads to key holders, public DHT metadata/IP exposure
  as normal for Hyperswarm, no application-level spam/rate limit because only the writer key
  holder can append, catch-up requires an online peer with the missing blocks, sender clock used
  for `time`, and the narrow crash-replay window described in non-goals.

## 7. Test list

All tests use Brittle and CommonJS (`require`) with isolated temporary storage directories. P2P
tests use a local loopback HyperDHT bootstrapper and pass test DHT instances via the constructor
`dht` option; no test depends on the public network. Teardown destroys swarms/nodes and removes
temp storage. Asynchronous assertions use event/condition helpers with timeouts, not fragile long
sleeps.

1. **Module loading / packaging** (`commonjs` checks in tests)
   - `require('..')` (and package self-reference where applicable) returns the constructor
     function; package has CommonJS metadata/exports and no runtime `node:*` imports.
   - Constructor/API smoke works through CommonJS without ESM syntax.
2. **Format and compatibility** (`format.test.js`)
   - Encode/decode full canonical v1 blocks with all fields, including Unicode, multiline body,
     nested `data`, all priority values, and defaulted body/data/priority.
   - Package adds valid `id` (`<sender-key>:<index>`) and 24-char valid UTC `time`; generated IDs
     are unique/stable and sequential across sends; sender-set `id`/`time` are rejected as extra
     fields.
   - Decode stored v1 fixture blocks (old stored notification compatibility).
   - Reject title/body-only draft shape, missing/extra keys, wrong `v`, bad JSON, wrong types,
     bad priority, bad ID (wrong key/index format), bad time/calendar date, invalid data
     (non-object top level, cycles, unsupported JSON values, dangerous keys, depth > 8, size >
     2048 bytes), and oversized blocks.
   - UTF-8 byte boundaries: type 1/64 accepted, 65 rejected, empty/whitespace/leading-trailing
     whitespace/control chars rejected; title 1/256 accepted, 257/control/empty rejected; body 0/
     4096 accepted, 4097 rejected; encoded block up to 16384 accepted, above rejected (including
     escaping overhead).
3. **Validation and API misuse** (`validation.test.js`)
   - Invalid storage/key/types (`types` non-array, >128, invalid entries; `types` on sender).
   - `send()` missing type/title, non-object/array/null, extra keys, bad body/data/priority,
     oversized block: `INVALID_NOTIFICATION` and no block appended.
   - `list()` invalid options/type/limit (0, 501, float, unknown key) rejects with
     `INVALID_LIST_OPTIONS`; `markAsRead()` malformed/foreign ID rejects with `INVALID_ID`.
   - `send()`/`markAsRead()`/`unreadCount()`/`list()`/`listen()` before `ready()` reject with
     `NOT_READY`; sender read APIs reject `NOT_RECEIVER`; receiver `send()` rejects
     `NOT_WRITABLE`; delivered-but-unknown mark rejects `NOTIFICATION_NOT_FOUND`.
4. **Ready/key and live send/receive** (`send-receive.test.js`)
   - Sender `ready()` exposes 64-char lowercase hex `key`; reopening same sender storage yields
     same key. Receiver normalizes hex/Buffer key.
   - Two instances on local testnet; sender sends multiple notifications before/after receiver
     `listen()`; receiver emits exact public objects `{ id, time, type, title, body, data,
     priority }` in index order, with defaults and explicit values preserved; sender does not
     emit own notifications; `send()` resolves to same stored object.
   - Receiver cannot append; malformed ID/time from raw writer treated as invalid remote block.
5. **Type filters** (`type-filter.test.js`)
   - Omitted `types` receives all; selected `types` receives only matching notifications; `[]`
     receives none; duplicates dedupe.
   - Nonmatching valid blocks do not emit, do not count unread, do not appear in `list`, and
     cannot be marked read. They advance delivery cursor so a later restart with a wider filter
     does not deliver old previously filtered blocks; only newly appended matching blocks
     are delivered. Fresh storage with wider filter can catch up matching history.
6. **Offline catch-up, restart, cursor** (`offline-catchup.test.js`, `restart.test.js`)
   - Sender publishes while receiver is not running; receiver starts later (sender online) and
     receives every selected notification in order. Large backlog emits each once in order.
   - Receiver receives, closes cleanly, reopens same storage/key; old notifications are not
     emitted again; read/unread and list persist. Sender restart keeps key/history; new sends
     reach restarted receiver only once.
   - Receiver closes immediately from inside `'notification'` handler (including awaiting
     `markAsRead` before/after close where valid); after restart that notification is not
     repeated, later blocks continue, and accepted read state is not lost.
   - Fresh receiver storage catches up all selected history (cursor starts at -1).
   - Reopen with same storage and changed `types` does not retroactively deliver filtered blocks.
7. **Several receivers and peer-copy catch-up** (`several-receivers.test.js`)
   - Three simultaneous receivers each receive all selected live notifications once.
   - A late fourth receiver catches up full history then receives live notifications.
   - Peer with copy while sender offline: receiver A receives history; sender closes; fresh
     receiver B starts with key and catches up from still-online receiver A (receiver is
     server+client and uploads blocks it has); after sender returns, B receives new sends.
   - With sender and all copy-holding peers offline, a fresh receiver does not receive missing
     blocks (documented availability limitation).
8. **Read state, unread count, list** (`read-state.test.js`)
   - Delivered notifications are unread by default: `unreadCount()` equals delivered selected
     count while delivery cursor has advanced; no automatic read on delivery.
   - `list()` returns newest-first entries with correct `read` flags, default limit 50, custom
     limit, `type` filter, only selected/delivered entries; returned objects are fresh copies.
   - `markAsRead(id)` persists, decreases `unreadCount()` by one, flips `list().read`, is
     idempotent, works inside event handler, and does not emit events or move delivery cursor.
   - Marking one notification read leaves others unread; marking all gives count 0. Marking a
     filtered/unknown/not-yet-delivered ID rejects `NOTIFICATION_NOT_FOUND`.
   - Clean restart preserves read IDs and unread status; read state and cursor are independent
     (clearing/restarting read state does not redeliver; advancing cursor does not mark read).
   - Multiple receivers have independent read state for the same notification ID.
   - Corrupted local read-state ledger rejects `ready()` with `INVALID_READ_STATE`; corrupted
     delivery ledger rejects with `INVALID_CURSOR` without silently replaying.
9. **Malformed/unsupported remote blocks** (`malformed-remote.test.js`)
   - Raw Hypercore writer on local testnet appends invalid JSON, old title/body-only draft shape,
     invalid v1 shape, wrong ID prefix/index, bad time, invalid data/priority, oversized block,
     and unsupported future version; package receiver emits `'warning'`, no `'notification'`,
     advances cursor/delivery ledger, and continues processing a following valid selected block.
   - Skipped blocks are not listed/markable/counted unread; after restart they neither re-warn
     nor replay; valid blocks after them deliver once.
10. **Clean shutdown and lifecycle** (`shutdown.test.js`)
    - `close()` is idempotent and safe before `ready()` and while another operation is pending.
    - `close()` during blocked/failed catch-up resolves promptly, leaves no live swarm/core
      handles, waits for already-accepted state writes, and no `'notification'` fires after close
      begins.
    - All public methods after `close()` reject with `CLOSED`.
    - Repeated/concurrent `ready()`/`listen()` calls are safe and do not duplicate listeners,
      connections, or events.
    - Invalid storage and corrupted local state reject predictably; peer churn/connection errors
      do not become unhandled errors.

11. **Helper config and storage separation** (`helper-config.test.js`, M9)
    - Valid v1 config accepts key, optional types, absolute storage/appStorage; rejects missing
      or wrong `v`, bad/missing key, invalid/too-many types, relative/empty storage, unknown
      fields, non-object JSON, and unreadable/missing config with stable codes.
    - `appStorage` equal to, inside, or containing helper `storage` (and the reverse) rejects with
      `HELPER_STORAGE_CONFLICT`; distinct sibling paths are accepted and resolved.
    - Tests use temp directories only; no real user config paths are touched.
12. **Helper notifier and daemon** (`helper-notifier.test.js`, `helper-daemon.test.js`, M9)
    - Notifier builds `notify-send` args without a shell for low/normal/high urgency
      (`low`/`normal`/`critical`), uses title and body/type fallback, and reports spawn/exit
      failures without throwing or stopping delivery.
    - With a local testnet sender and a fake notifier, a helper started in its own temp storage
      receives a notification and shows one popup while no app receiver is running (simulating the
      app being closed); payload title/body/priority are correct.
    - Helper keeps running after the "app" receiver closes; a popup fires for a new send. Restarting
      the helper with the same config/storage emits no old popup and catches up missed sends when
      the sender is online; type filters are honored.
    - Helper close is graceful/idempotent, releases storage, and leaves app storage untouched;
      with distinct storage an app receiver and helper can run together without sharing files.
    - Malformed remote blocks produce warnings without popups/crash; storage conflict is rejected
      before opening the receiver; tests never touch the real systemd service or show real popups.
13. **Linux helper service commands** (`helper-service.test.js`, M10; Linux adapter regression
    coverage in M10a)
    - Fake `systemctl` runner in temp XDG dirs records exact commands: `install` writes config
      (`0600`), writes a valid unit with absolute quoted `ExecStart`, daemon-reload, enable, start;
      `stop` calls stop; `status` reports active/inactive/not-installed without secrets; `uninstall`
      disables/removes unit/config and preserves storage unless `--purge`, which removes it.
    - Reinstall updates config; bad/missing key/flags fail before touching the service; storage
      conflicts fail before writing anything; idempotent stop/status/uninstall are safe; no real
      user systemd directory or service is modified.
14. **Platform adapter selection and shared helper contract** (`helper-platform.test.js`, M10a)
    - Automatic selection maps `linux`/`win32`/`darwin` to the right adapter and rejects
      unsupported platforms with a stable code; tests can inject platform/adapter/fake runners.
    - Same config v1 validation, storage-conflict checks (including Windows path normalization,
      drive/UNC and case-insensitive comparisons), key/type normalization, status shape, and CLI
      output on all adapters; no OS-specific imports/code in `src/` or core entry.
    - Daemon starts via selected platform notifier with fake notifier/local testnet; popup/warning
      failures contained; close idempotent; app/helper storage remain separate.
    - Linux regression tests continue passing unchanged in behavior under the adapter.
15. **Windows native helper adapter** (`helper-windows.test.js`, M10a)
    - Popup adapter builds Windows-native WinRT toast commands/arguments without a shell for
      low/normal/high, title, body/type fallback, Unicode, quotes, newlines, and leading dashes;
      uses the built-in Windows PowerShell AppUserModelID with no shortcut creation; toast script
      builds `ToastGeneric` XML with safe text nodes; logs the notifier setting and PowerShell
      stderr; script writes errors to stderr and exits non-zero; spawn/exit failures report
      `NOTIFY_FAILED` without stopping delivery.
    - Fake Windows login-startup/service runner records exact install/start/stop/status/uninstall
      operations using temp Windows-style isolated paths; config restrictive permissions, generated
      startup entry/script with quoted absolute Node/daemon/config paths for paths with spaces;
      reinstall updates config/startup; `--purge` behavior; status active/inactive/not-installed
      without full key.
    - Bad/missing key/flags and storage conflicts (equal, nested, case-insensitive, drive/UNC)
      fail before writing anything or invoking commands; idempotent stop/status/uninstall; no WSL,
      systemd, `notify-send`, admin elevation, or real Windows startup/popup is invoked.
16. **macOS native helper adapter** (`helper-macos.test.js`, M10b)
    - Popup adapter builds native macOS notification commands/arguments without a shell for
      priority/title/body/fallback/escaping (quotes, newlines, Unicode, leading dashes) and reports
      spawn/exit failures without stopping delivery.
    - LaunchAgent generation is valid plist XML with escaped paths/arguments, absolute Node/daemon/
      config paths (including spaces), `RunAtLoad`, and fixed label; fake launchctl runner records
      install/bootstrap/start/stop/status/uninstall(+purge) operations, temp macOS paths, idempotent
      behavior, status without full key.
    - Bad/missing key/flags and storage conflicts fail before writing anything or invoking
      commands; no real LaunchAgent is loaded/removed, no real Notification Center popup is shown,
      and no macOS login/startup setting is changed.
17. **GitHub Actions all three OSes + README tested/untested separation**
    (`helper-ci-contract.test.js` where necessary, `.github/workflows/ci.yml`, README; M10c)
    - Workflow has Ubuntu, Windows, and macOS jobs with Node versions supported by `>=20`, runs
      `npm ci` and `npm test`, uses no secrets, and never runs real service/startup/popup actions.
    - All core and helper unit tests run on all three runners with injected platform/fakes and
      temp homes; each native runner also verifies default adapter selection and `status`
      not-installed behavior safely. No real user startup files or notification tools are invoked.
    - README has explicit per-OS tested vs. not-tested rows for automated CI, fake-adapter tests,
      real desktop popup manual verification, and real login-startup install/verification; no
      untested flow is claimed as tested.
18. **Optional blind-push local dry-run** (`blind-push-local.test.js`, M11 — deferred)
    - Local testnet: sender + local blind peer + dry-run gateway + receiver path; sender registers
      the core and sends a blind-push notification; gateway dry-run logs a push payload; receiver
      verifies/learns newer state and fetches/receives the notification; core message format remains
      compatible, invalid payloads fail closed, and no public network/Firebase/APNs is used.
    - Setup guide contains confirmed config keys/flags for Firebase and APNs plus dry-run and
      credential-hygiene steps.
19. **Per-app helper identity and Windows custom name/icon** (`helper-identity.test.js` plus
    extensions to helper config/service/platform/windows/notifier/daemon tests; M12 — implemented, two-app flow verified on real Windows)
    - CLI and Node helper API accept `install --app-id/--app-name/--icon` and
      `stop/status/uninstall --app-id` with identical validation; omitted options keep legacy
      commands, paths, config, startup, PID, and popup behavior exactly unchanged. Reject missing/
      duplicate flags, identity fields without app-id, traversal/reserved/uppercase/overlong app
      ids, unsafe app names, invalid/missing/dir/unreadable/too-large/wrong-format icons before
      any writes/commands.
    - Linux/Windows path resolution gives each named app distinct config/storage/PID (where
      applicable)/systemd unit/Run value/identity registry key/icon paths while legacy paths stay
      unchanged; two apps can be installed simultaneously and stop/status/uninstall/purge one
      never affects the other or legacy; reinstall updates only that app and removes its obsolete
      identity registry key/icon when identity is removed.
    - Windows fake popup/runner tests verify per-app AppUserModelId registry arguments/no shell,
      DisplayName/IconUri readback verification, custom popup AUMID/XML escaping, fallback to the
      built-in Windows PowerShell AUMID popup when custom identity/icon is missing or fails with
      logged warning, rollback on identity failure, and no real registry/Run/popup changes.
      Linux fake notifier tests verify `--app-name`/`--icon` arguments when configured and
      unchanged legacy arguments; daemon passes config identity to notifier.
    - Real Windows registry identity (`HKCU\\Software\\Classes\\AppUserModelId\\<id>` with
      `DisplayName` + `IconUri` PNG) was confirmed by the user; the user then tested two apps with
      custom Windows identity on real Windows and it worked, so the full two-app helper flow is
      verified on real Windows.

Test rules during implementation: write the test first for each milestone, watch it fail, add
code, run **all** tests after each milestone, and never delete or weaken a test to make it pass.
Tests and CI must use injected platform adapters/fake command runners/fake notifiers and temp
directories; never open real popups, install real login-startup entries, or change startup
settings. After each milestone report in simple words what works, how to test it, and what is not
done yet, then stop and wait for `continue` before starting the next milestone.

## 8. Milestones (test first, then code; run all tests after each)

- [x] **M1 — CommonJS scaffold, v1 format, validation**
  - Write failing full-shape format/validation tests and full-shape stored-v1 fixture first.
  - Add CommonJS `package.json` at 0.1.0 (no `"type": "module"`), `index.js`, dependencies,
    `.gitignore`, `src/constants.js`, `src/errors.js`, `src/format.js`, initial `CHANGELOG.md`.
  - Implement full v1 encode/decode, defaults, package-generated ID/time, strict input/remote
    validation, data/JSON rules, byte/size limits; reject old draft shape.
  - Run all tests; update `plan.md` checkboxes/notes.

- [x] **M2 — Local testnet harness + live send/receive**
  - Add temp/testnet helpers and failing CommonJS loading + send/receive tests (ready, key,
    `send()` with all fields/defaults, generated `id`/`time`, serialization, receiver read-only,
    invalid send appends nothing).
  - Implement `Hypernotification` lifecycle for sender/receiver, Corestore/Hypercore setup,
    Hyperswarm discovery by discovery key, `store.replicate(connection)`, sender append queue,
    `'notification'`/`'warning'` events, basic close.
  - Run all tests; update `plan.md` and `CHANGELOG.md`.

- [x] **M3 — Receiver type filters**
  - Write failing `type-filter.test.js` first (omitted/selected/empty filters, validation,
    filtered blocks never emitted/delivered).
  - Implement `types` option validation and delivery decision in receiver processing; persist
    enough delivery information to distinguish filtered/skipped blocks from delivered ones.
  - Run all tests; update `plan.md` and `CHANGELOG.md`.

- [x] **M4 — Offline catch-up, restart cursor, peer-copy catch-up**
  - Write failing offline-catch-up, restart, close-in-handler, changed-filter restart, and
    sender-offline peer-copy tests first.
  - Implement local delivery ledger/cursor core with strict loading, receiver server+client join,
    single-flight event-driven drain, reconnect/catch-up, abortable close, and cursor
    persistence coordination.
  - Run all tests; update `plan.md`, `CHANGELOG.md`, and start README API/format/catch-up docs
    (including the online-peer requirement).

- [x] **M5 — Several receivers**
  - Write failing multi-receiver live and late-joiner catch-up tests first.
  - Fix any discovery/replication/concurrency issues so receivers can serve stored blocks to
    each other and each receiver delivers every selected notification exactly once per clean run.
  - Run all tests; update `plan.md` and `CHANGELOG.md`.

- [x] **M6 — Local read state, markAsRead, unreadCount, list**
  - Write failing `read-state.test.js` first (delivered-is-unread, mark/read persistence,
    idempotency, list ordering/filter/limit, event-handler mark, restart, independent receivers,
    type filter interaction, corrupted state, role/error codes).
  - Implement separate local read-state core, delivery-ledger ID lookups, `markAsRead()`,
    `unreadCount()`, `list()`, serialized state writes, and close coordination for pending state
    updates.
  - Run all tests; update `plan.md`, `CHANGELOG.md`, and README read-state/API docs.

- [x] **M7 — Malformed remote blocks, errors, clean shutdown**
  - Write failing malformed-remote and shutdown/lifecycle tests first.
  - Implement `'warning'` skip path for all invalid/unsupported/oversized/old-draft blocks,
    socket error containment, cursor/read-state corruption errors, abortable shutdown, and
    remaining error paths.
  - Run all tests; update `plan.md` and `CHANGELOG.md`.

- [x] **M8 — Examples (terminal + Electron popup) and release-candidate docs**
  - Add CommonJS `examples/sender.js` (prints key, sends each typed line as a notification) and
    `examples/receiver.js <key> [types...]` (prints each notification).
  - Add `examples/electron/`: CJS hello-pear-electron-shaped Bare worker requiring
    `hypernotification`, Electron main process showing a desktop popup via Electron's
    `Notification` API when a worker notification arrives, bridge/renderer files demonstrating
    list/unread/markAsRead, and README integration/run steps.
  - Finalize `README.md`: CommonJS usage, install, full API, data format, limits, type filters,
    delivery-vs-read semantics, Node/Bare/hello-pear-electron worker notes, error/crash-replay
    semantics, terminal and Electron examples, two-laptop public-network walkthrough, and an
    explicit statement that catch-up needs the sender or another peer with a copy of the missing
    blocks to be online.
  - Finalize `CHANGELOG.md` at 0.1.0 and check off completed milestones in `plan.md`.
  - Run full test suite, CommonJS worker/import smoke checks, and local two-process example smoke
    test. Do not bump version or publish without approval.

- [x] **M9 — Background helper daemon, OS popups, isolated storage**
  - Write failing helper-config, helper-notifier, and helper-daemon tests first (valid/invalid
    config, storage conflicts, popup args/error handling, app-closed delivery on local testnet,
    restart/catch-up, type filters, malformed blocks, clean close, distinct storage).
  - Add `helper/config.js`, `helper/notifier.js`, and `helper/daemon.js` using only Node built-ins
    plus the public core API; add `helper` to package `files`; add a manual run example in docs.
  - Do not add OS code to `src/`, do not install a service or show real popups in tests, do not
    bump version. Run all tests; update `plan.md`, `README.md`, and `CHANGELOG.md` (Unreleased).

- [x] **M10 — Helper install/stop/status/uninstall commands and login startup (Linux only;
  Windows/macOS support in M10a–M10b)**
  - Write failing `helper-service.test.js` first with a fake systemctl runner and temp
    XDG/HYPERNOTIFICATION_HELPER_HOME directories.
  - Implement `helper/service.js` and `helper/cli.js`: strict config/storage-conflict checks,
    mode-0600 config, systemd user unit with quoted absolute ExecStart and `WantedBy=default.target`,
    install/enable/start, stop, status, uninstall (+ `--purge`), safe idempotency, no secret output.
  - Document exact commands, login/WSL caveat, and that running `install` on the real laptop
    requires the user's permission. Do not execute install or change startup settings. Run all
    tests; update `plan.md`, `README.md`, and `CHANGELOG.md`.

- [x] **M10a — Platform adapter abstraction + native Windows helper**
  - Wrote failing tests first: `helper-platform.test.js` (automatic adapter selection and shared
    config/storage/CLI/daemon contract), `helper-windows.test.js` (Windows path resolution and
    conflict comparisons, native popup argument/escaping/error containment, fake Windows
    login-startup/service runner install/start/stop/status/uninstall/purge, idempotency, bad
    input/storage conflict before writes, CLI output without full key), and Linux adapter
    regression coverage so existing M9–M10 behavior stays passing.
  - Refactored helper selection behind `helper/platform/index.js` and
    `helper/platform/linux.js`; preserved Linux behavior/paths/commands. Added
    `helper/platform/win32.js` and `helper/platform/win32-notify.ps1` for **native Windows**:
    no WSL, no systemd, no `notify-send`, no admin elevation/system-wide changes; per-user
    `HKCU` Run login startup via `reg.exe`; Windows drive/UNC/case-insensitive storage checks;
    Windows user-profile config/data/startup paths with `HYPERNOTIFICATION_HELPER_HOME` override;
    same install/stop/status/uninstall(+purge) semantics and daemon behavior.
  - Confirmed Windows mechanisms from official Microsoft documentation (Windows PowerShell 5.1,
    WinRT `ToastNotificationManager`/`ToastNotification`/`ToastGeneric` XML, Run/RunOnce
    registry keys, reg add/query/delete, taskkill) before implementation. No new npm
    dependencies; implementation tests never ran real install or startup changes. Helper
    path/mode test assertions avoid Linux-only assumptions so the suite can run on Windows. Core
    `src/` and version remain unchanged. Full Linux-host suite passes 75/75 tests and 879/879
    asserts. Updated `plan.md`, `README.md`, and `CHANGELOG.md` (Unreleased); stopped for
    approval before M10b/M10c.
  - **Real-Windows findings and follow-up:** the user's manual test of
    `NotifyIcon.ShowBalloonTip` on real Windows ran without errors but showed no popup; a custom
    per-user shortcut/AUMID WinRT toast (`Hypernotification.ToastTest`) also printed "Toast sent"
    but displayed nothing. Both were rejected. A WinRT toast using the built-in Windows
    PowerShell AppUserModelID
    `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`
    **did appear** on the user's real Windows laptop.
  - **M10a follow-up — WinRT toast popup replacement (implemented):** wrote failing
    `helper-windows.test.js`/toast-script tests first (fake PowerShell/reg/taskkill runners and
    temp homes; verify built-in PowerShell AUMID, no shortcut creation, `ToastNotificationManager`
    + `ToastNotification` + `XmlDocument` + `ToastGeneric` XML, `CreateTextNode` title/body
    safety, environment variables/no shell, notifier setting/error logging, PowerShell stderr
    capture and non-zero script exit, error containment, no real toast/registry/shortcut changes
    in tests). Replaced `win32-notify.ps1` with built-in Windows PowerShell 5.1 WinRT
    `ToastNotificationManager` + `ToastNotification` + `XmlDocument` using `ToastGeneric` XML,
    the built-in PowerShell AUMID, and no shortcut; kept title/body via environment variables and
    no shell. Updated `win32.js`/`daemon.js` to log the notifier setting and PowerShell
    stderr/failures, and updated docs to note popups show as **"Windows PowerShell"** and that a
    custom app name/icon is future work. Removed legacy WinForms/balloon test expectations and
    added Windows-host portability fixes (POSIX path/mode assumptions, forced Linux platform for
    the Linux CLI process test). Full Linux-host suite passes 75/75 tests and 879/879 asserts.
    Windows popup is tested on real Windows and working. Windows login startup is tested on real
    Windows and passed: after signing back in, the popup appeared without running `install`
    again. Linux popup on WSL2 failed (notification service did not start) and is not tested on a
    real Linux desktop. macOS was not implemented yet at M10a (see M10b below).

- [x] **M10b — Native macOS helper adapter (implemented; not tested on a real Mac)**
  - Wrote `test/helper-macos.test.js` first: macOS path resolution with isolated home, native
    popup command/argument/env escaping/title/body/fallback/error containment, LaunchAgent plist
    generation (valid XML, escaped paths, absolute Node/daemon/config paths with spaces,
    `RunAtLoad`, unique per-app label), fake `launchctl` runner
    install/bootstrap/start/stop/status/uninstall(+purge), idempotency, rollback on bootstrap
    failure, bad input/storage conflict before writes, two-app isolation, and CLI/Node API output
    without full key.
  - Implemented `helper/platform/darwin.js` and registered `darwin` in
    `helper/platform/index.js`: `/usr/bin/osascript display notification` popups without a shell
    and per-user LaunchAgent login startup under `~/Library/LaunchAgents/`, user-profile
    config/data paths under `~/Library/Application Support/`,
    `HYPERNOTIFICATION_HELPER_HOME` override, same commands/config v1/storage separation/status
    semantics as Linux/Windows including M12 `appId`/`appName`/`icon`. Official Apple docs
    confirmed `display notification` parameter limits and LaunchAgent plist/permissions; Apple's
    hosted `launchctl(1)` man page 404s, so the user approved modern
    `bootstrap`/`bootout`/`print` commands (to be checked against `man launchctl` on the Mac) and
    the documented limitation that custom Notification Center sender name/icon are not possible
    with osascript (`--app-name` is the subtitle; `--icon` is validated/copied but not displayed).
    No new npm dependencies; Windows/Linux behavior unchanged.
  - No real LaunchAgent was loaded/removed, no real popup was shown, and no login setting was
    changed by the implementer. Core `src/` and version `0.1.0` remain unchanged. Full suite passes
    (105/105 tests, 1376/1376 asserts); `plan.md`, `README.md`, and `CHANGELOG.md` (Unreleased)
    updated with Terminal steps and honest tested vs untested status. Stop for user review and
    real-Mac verification.

- [ ] **M10c — GitHub Actions tests for Linux, Windows, macOS + README tested/untested separation
  (awaiting user approval)**
  - Add `.github/workflows/ci.yml` with a native-runner matrix (`ubuntu-latest`, `windows-latest`,
    `macos-latest`) and Node versions within `>=20`, running `npm ci` and `npm test`; no secrets,
    no global installs, no real popup/startup side effects. Ensure core tests and all platform
    adapter unit tests pass on every runner using temp homes, injected platform/fakes, and safe
    `status` not-installed smoke checks on each native host; fix cross-platform path/line-ending
    or test assumptions without weakening tests.
  - Update `README.md` with an explicit per-OS **Tested vs. not tested** section covering
    automated CI, fake-adapter coverage, real desktop popup manual verification, and real
    login-startup install/verification, including that Windows runs natively without WSL and that
    no startup/login changes were made without user permission. Only mark a flow tested after an
    actual CI run or manual verification passed; clearly mark anything unverified.
  - Run all locally available tests, update `plan.md`, `README.md`, and `CHANGELOG.md`
    (Unreleased; version stays 0.1.0), report exact CI/manual status and what remains untested,
    then stop. Do not start M11.

- [ ] **M11 — Optional blind-push for mobile with local testnet + dry-run gateway (deferred; do
  not start until M10a–M10c are approved and complete)**
  - Deferred per user request; keep in the plan for later.
  - Before coding, confirm exact APIs/config/flags from the listed repos/docs and installed
    package sources. If any required API cannot be confirmed, stop and ask.
  - Write failing local testnet test first (sender + blind peer + dry-run gateway + receiver
    proof/verify/fetch path, invalid payload handling, no public network/credentials).
  - Add optional module under `helper/blind-push/` and setup guide `docs/MOBILE_PUSH.md` for
    Firebase service-account config, APNs key/topic, gateway config, sender/receiver wiring,
    dry-run, and credential hygiene. Keep optional deps out of core loading paths.
  - Run all tests; update `plan.md`, `README.md`, `CHANGELOG.md` (Unreleased, still version
    0.1.0). Report and stop.

- [x] **M12 — Per-app helper identity, custom app name/icon, and isolated instances (implemented; two-app flow verified on real Windows)**
  - Registry identity method was confirmed on real Windows by the user (`DisplayName` + `IconUri`
    PNG under `HKCU\\Software\\Classes\\AppUserModelId\\<id>`); no shortcut is created. The user
    then tested two apps with custom identity on real Windows and it worked.
  - Write failing tests first (`helper-identity.test.js` and extensions to config/service/
    platform/windows/notifier/daemon tests) covering CLI/Node API parity, `install --app-id
    --app-name --icon`, `stop/status/uninstall --app-id`, legacy no-option compatibility,
    validation failures before writes, per-app config/storage/PID/systemd unit/Run value/identity
    registry key/icon paths and cleanup isolation, two apps plus legacy coexisting, Windows
    registry arguments/readback/no-shell tests, custom AUMID toast escaping, fallback-to-
    PowerShell AUMID on missing/failing custom identity with warning logging and rollback, Linux
    `--app-name`/`--icon` notify-send args, and daemon identity passing.
  - Add Node-only `helper/index.js` public helper API with package subpath export; extend config
    v1 with optional validated identity fields; extend adapters/path resolution for per-app
    isolation; implement Linux app name/icon arguments and Windows registry identity + notifier
    identity/fallback. Core `src/`, core public API, and version `0.1.0` remain unchanged; no new
    npm dependencies; no real install/registry/popup/startup changes in tests or by the
    implementer.
  - Run full suite, update `plan.md`, `README.md` (CLI + code examples, isolation/validation,
    Windows registry identity explanation, fallback, honest tested/untested table), and
    `CHANGELOG.md` (Unreleased); stop for review. Never commit, push, or publish; the user's
    two-app real-Windows verification has passed, while Linux desktop popup/login startup and
    packaged Electron apps remain untested and macOS M10b is implemented with fake-runner tests
    only (not tested on a real Mac).

## 9. Versioning and documentation rules

- Start at `0.1.0`; while below `1.0.0`, breaking changes bump minor, new features bump minor,
  fixes bump patch.
- Every feature update also updates `plan.md`, tests, code, and `CHANGELOG.md`.
- Stored v1 notifications (full shape above) remain readable; compatibility is covered by tests
  and fixtures. The unreleased title/body-only draft shape is not a valid v1 format.
- README must state: catch-up requires the sender, or a peer that already has a copy of the
  missing blocks, to be online.
- The helper extension is documented outside the core API; README must state that the helper has
  its own storage and never shares storage with the app, that installing any OS service/startup
  entry requires user permission, and that mobile blind-push requires external Firebase/APNs
  credentials that are not stored in this repository.
- README must separate **tested** from **not tested** for each OS (Linux, Windows, macOS) and each
  flow: automated CI/fake-adapter coverage, real desktop popup verification, and real login
  startup installation/verification. Windows instructions must describe native Windows support
  (no WSL required). Never label a flow tested until CI or manual verification actually passed;
  clearly list manual verification still pending.
- Cross-platform helper work must not change `src/`, the public core API, or OS-specific code in
  the core package; adapters live only under `helper/platform/`.
- Per-app helper identity (M12) adds only helper-level options and a Node-only helper subpath
  entrypoint; `require('hypernotification')` and Bare-compatible core loading must not load helper
  or OS code. README must document legacy default behavior, per-app isolation/validation, the
  current popup fallback, and the Windows registry `DisplayName`/`IconUri` method; full helper
  custom Windows identity was verified by the user's two-app real-Windows test, while real Linux
  desktop popup/login startup and packaged Electron apps remain untested, and macOS M10b is
  implemented with fake-runner tests only (not tested on a real Mac). New helper features remain
  under `Unreleased` with version `0.1.0` until approval.
- New extension work is recorded under an `Unreleased` changelog section while version stays
  `0.1.0`; no version bump occurs until the user approves one.
- Never bump the version or run `npm publish` without explicit user approval.
- Do not run any real install, stop/uninstall affecting user startup, or login-startup setting
  change on the user's machine without explicit approval; tests/CI use fakes and temp directories.
