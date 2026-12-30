# hypernotification

Peer-to-peer notifications built on **Hyperswarm**, **Corestore**, and **Hypercore**. A sender
owns a signed append-only log and shares its public key; receivers subscribe to that key,
discover peers over the DHT, and receive validated notifications live or catch up on blocks
appended while they were offline.

- **Package:** CommonJS (`require('hypernotification')`), version `0.1.0`, Node.js 20+ and Bare
- **Core notification API:** sender/receiver, type filters, delivery cursor, local read state,
  `send()`, `list()`, `unreadCount()`, `markAsRead()`, live `notification`/`warning` events
- **Desktop helper:** separate background receiver with its own storage, a one-call app API
  (`enable`/`disable`/`status`), a CLI, and Linux, Windows, and macOS adapters
- **Examples:** terminal sender/receiver and a `hello-pear-electron` desktop-popup example

**Documentation:** [Documentation index](docs/index.md) · [Simple usage guide](USAGE.md) ·
[Changelog](CHANGELOG.md) · [Electron example](examples/electron/README.md)

## Table of Contents

- [Introduction](#introduction)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Complete API](#complete-api)
- [Integration](#integration)
- [Cross-Platform Setup and Testing](#cross-platform-setup-and-testing)
- [Testing Your Own System](#testing-your-own-system)
- [Troubleshooting and FAQ](#troubleshooting-and-faq)
- [Contributing and Development](#contributing-and-development)
- [Additional Information](#additional-information)
- [Documentation Index](#documentation-index)

## Introduction

### What it is and the problem it solves

Normal push or desktop notification delivery needs a central application server or vendor push
service. `hypernotification` removes that server: a sender appends JSON notifications to its own
signed Hypercore, receivers subscribe using the sender's 64-character public key, and peers
exchange blocks over encrypted Hyperswarm connections.

```text
Sender (owns writable Hypercore)
   |  append notification block
   v
Hypercore log  <-- replication over encrypted Hyperswarm connections -->  Receivers
                                                                        (open the key read-only)
```

Receivers validate every block, keep a local delivery cursor, and maintain separate local read
state. A background desktop helper can run the same receiver logic as its own process, with its
own storage, so desktop popups work while the main app is closed.

### Features

- Versioned v1 notification format: `type`, `title`, `body`, `data`, `priority`, package-generated
  `id` and UTC `time`
- Strict validation and size limits, with malformed remote blocks reported as `warning` events
- Receiver type filters (`types`), local delivery ledger, and separate local read state
- Persistent sender key/history and offline catch-up while the sender or another peer holding the
  missing blocks is online
- Node.js 20+ and Bare support for the core package; CommonJS entry points with no ESM package entry
- Background desktop helper with per-app isolation, custom app name/icon where supported, login
  startup, and Node/CLI control
- Terminal examples, an Electron example, and an automated test suite using a local loopback DHT
  test network

### Use cases

- Build/CI/job completion notifications sent directly from a local tool or service
- Peer-to-peer app events, in-app inboxes, and unread badges without a notification backend
- Desktop notifications from a long-running Node or Electron app
- Local tools on a shared network that need a simple append-only notification feed

See [Architecture](docs/architecture.md) for internals and [Integration guide](docs/integration-guide.md)
for app patterns.

### Requirements

- Node.js **20 or newer** (declared in `engines`)
- npm and Git for clone/local development
- Bare only if you embed the core package in a Bare application
- Desktop helper support: Linux (`systemd --user` + `notify-send`), native Windows (PowerShell 5.1
  toast + `HKCU` Run startup), or macOS (`launchctl` LaunchAgent + `/usr/bin/osascript`);
  other platforms reject with `UNSUPPORTED_PLATFORM`

There is **no build step**. The package is CommonJS and runs directly from `index.js` and
`helper/`. The only npm script is `test` (`npm test`).

## Installation

### Install as a dependency

When the package is available from your registry:

```sh
npm install hypernotification
```

> The repository version is `0.1.0`. If it is not published to your registry, use the local
> clone or tarball methods below.

### Install from a local clone directory

In your app folder, install the clone by path:

```sh
npm install ../hypernotification
```

### Create and install a local tarball

Inside the package checkout:

```sh
npm pack
```

Then in your app folder:

```sh
npm install ../hypernotification/hypernotification-0.1.0.tgz
```

### Clone the repository for development

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
```

`npm ci` (or `npm install`) installs dependencies only. It does **not** install the desktop helper,
start a background daemon, or add a login startup entry. Those changes happen only when you call
`helper.enable()`/`helper.install()`, run the helper CLI `install`, or run the daemon explicitly.

### Package entry points

| Import/command | Target | Notes |
| --- | --- | --- |
| `require('hypernotification')` | `index.js` | CommonJS core constructor; works in Node and Bare |
| `require('hypernotification/helper')` | `helper/index.js` | Node-only helper API; uses `node:*` modules |
| `npx hypernotification-helper` | `./helper/cli.js` | Helper CLI installed by the package `bin` entry |
| `node helper/cli.js ...` | `./helper/cli.js` | Same CLI from a repository checkout |

There is no ESM package entry; use CommonJS `require()` (or a bundler's CommonJS interop). The
core package does not load helper code. Full install details are in
[docs/installation.md](docs/installation.md).

## Quick Start

These runnable steps use the repository terminal examples and the public Hyperswarm DHT.

1. In the repository checkout, install dependencies and run the tests:

   ```sh
   npm ci
   npm test
   ```

2. Start the sender in terminal 1:

   ```sh
   node examples/sender.js
   ```

   It prints a 64-character `Sender key: ...` and waits for typed lines.

3. Start the receiver in terminal 2, passing that key (optionally followed by type filters):

   ```sh
   node examples/receiver.js <sender-key> message
   ```

4. Type a line in terminal 1 and press Enter. Terminal 2 prints the notification. Stop either
   example with `Ctrl+C`.

Both examples persist data under `./hypernotification-data/` by default. Set
`HYPERNOTIFICATION_STORAGE` to use another directory. Keep the sender (or another peer with the
missing blocks) online for offline receivers to catch up.

### Minimal app code

Sender:

```js
const Hypernotification = require('hypernotification')

async function main () {
  const sender = new Hypernotification('./data/sender')

  await sender.ready()
  await sender.listen()
  console.log('Sender key:', sender.key)

  const notification = await sender.send({
    type: 'build.finished',
    title: 'Build finished',
    body: 'All checks passed.',
    data: { branch: 'main' },
    priority: 'high'
  })
  console.log('Sent:', notification.id)

  // Keep the sender process online while receivers need to catch up.
  // await sender.close() when shutting down.
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

Receiver (pass the sender key as `process.argv[2]`):

```js
const Hypernotification = require('hypernotification')

async function main () {
  const receiver = new Hypernotification('./data/receiver', {
    key: process.argv[2],
    types: ['build.finished', 'message'] // omit for all types; [] receives none
  })

  receiver.on('notification', (notification) => {
    console.log(notification.id, notification.type, notification.title)
    // await receiver.markAsRead(notification.id)
  })

  receiver.on('warning', (warning) => {
    console.warn('Skipped block:', warning.index, warning.code, warning.message)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('Unread:', await receiver.unreadCount())
  console.log('Recent:', await receiver.list({ type: 'build.finished', limit: 10 }))
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

### Turn on desktop popups from your app

```js
const helper = require('hypernotification/helper')

await helper.enable({
  key: senderKey,                 // 64-character hex sender.key
  appId: 'my-app',                // stable lowercase id, same on every call
  appName: 'My App',              // optional
  icon: '/absolute/path/icon.png',// optional absolute PNG, <= 1 MiB
  types: ['message']              // optional; omit for all types
})

const status = await helper.status({ appId: 'my-app' })
console.log(status.state) // 'active', 'inactive', or 'not-installed'

await helper.disable({ appId: 'my-app' }) // add purge: true to delete receiver storage
```

`helper.enable` starts a separate background receiver with its own storage and login startup. It
is safe to call on every app start: unchanged options are a no-op, changed options update and
restart that app's helper without replaying old notifications. More in the
[Helper guide](docs/helper-guide.md).

## Complete API

The full parameter, return, event, error, and CLI reference is in
[docs/api-reference.md](docs/api-reference.md). The summary below covers the public surface.

### Core: `require('hypernotification')`

#### `new Hypernotification(storage, options?)`

- `storage` (**required**): non-empty directory path string or Corestore-compatible storage object.
  Use the same storage to keep a sender key/history or receiver blocks/cursor/read state.
- `options` (optional object):
  - `key`: receiver subscription key as a 64-character hex string (case-insensitive) or a 32-byte
    `Uint8Array`/`Buffer`. Omit for a sender; supplying `key` opens the core read-only.
  - `types`: receiver-only array of up to 128 valid type strings; duplicates removed. Omitted
    receives all types; `[]` receives none. Invalid or supplied to a sender rejects `INVALID_TYPES`.
  - `dht`: advanced HyperDHT-compatible node for Hyperswarm; if omitted a public-network DHT is
    created. The package destroys a supplied node during `close()`.

Constructor errors surface when `ready()` is awaited: `INVALID_STORAGE`, `INVALID_KEY`,
`INVALID_TYPES`.

#### Instance property and methods

| Member | Params | Returns | Rules / errors |
| --- | --- | --- | --- |
| `key` | none | `string \| null` | `null` before `ready()` resolves; then lowercase 64-character hex core public key |
| `ready()` | none | `Promise<void>` | Opens Corestore, notification core, and receiver ledgers. Idempotent. Rejects `INVALID_STORAGE`, `INVALID_KEY`, `INVALID_TYPES`, `INVALID_CURSOR`, `INVALID_READ_STATE`, `CLOSED` |
| `listen()` | none | `Promise<void>` | Requires `ready()` (`NOT_READY`). Joins Hyperswarm on the core discovery key; sender is server-only, receiver is server+client. Idempotent |
| `send(input)` | notification input (below) | `Promise<Notification>` | Sender only (`NOT_WRITABLE` on receiver). Serialized in call order. Rejects `INVALID_NOTIFICATION`, `NOT_READY`, `NOT_WRITABLE`, `CLOSED` |
| `markAsRead(id)` | notification ID string | `Promise<void>` | Receiver only (`NOT_RECEIVER`). ID must belong to this core and already be delivered (`INVALID_ID`, `NOTIFICATION_NOT_FOUND`). Idempotent; persists before resolving |
| `unreadCount()` | none | `Promise<number>` | Receiver only. Counts delivered, valid, type-selected notifications not marked read |
| `list(options?)` | `{ type?, limit? }` | `Promise<NotificationWithRead[]>` | Receiver only. Newest first; default limit `50`, range `1`–`500`; fresh copies. Invalid options reject `INVALID_LIST_OPTIONS` |
| `close()` | none | `Promise<void>` | Idempotent; stops network activity, waits for pending writes, closes resources. Public methods reject `CLOSED` after close begins |

#### `send(input)` notification input

| Field | Required | Type | Default | Limits |
| --- | --- | --- | --- | --- |
| `type` | yes | string | — | 1–64 UTF-8 bytes, trimmed, no ASCII control characters |
| `title` | yes | string | — | 1–256 UTF-8 bytes, no ASCII control characters |
| `body` | no | string | `''` | 0–4096 UTF-8 bytes; newlines allowed |
| `data` | no | plain JSON object | `{}` | Compact UTF-8 JSON size ≤ 2048 bytes; depth ≤ 8; no cycles/functions/symbols/non-finite numbers/sparse arrays; keys `__proto__`, `constructor`, `prototype` rejected |
| `priority` | no | `'low' \| 'normal' \| 'high'` | `'normal'` | Exact lowercase string |

Unknown fields, caller-supplied `id`/`time`/`v`, wrong types, and invalid values reject
`INVALID_NOTIFICATION` and append nothing. The total encoded block limit is **16384 bytes**.
`send()` resolves to the stored public object `{ id, time, type, title, body, data, priority }`;
`id` is `<sender-key-hex>:<zero-based-block-index>` and `time` is sender-clock UTC ISO 8601 with
milliseconds. Ordering is by block index, not `time`.

#### `list(options?)` and notification objects

`list()` returns delivered notifications newest first:

```js
{
  id: 'a1b2…c3d4:12',
  time: '2026-12-26T12:34:56.789Z',
  type: 'build.finished',
  title: 'Build finished',
  body: 'All checks passed.',
  data: { branch: 'main' },
  priority: 'normal',
  read: false
}
```

`options.type` filters by exact type; a valid type not selected by the receiver returns `[]`.
`options.limit` is an integer from `1` to `500`, default `50`; unknown options or invalid values
reject `INVALID_LIST_OPTIONS`. Filtered-out and skipped blocks never appear.

#### Events

The instance extends `bare-events` `EventEmitter` (works in Node and Bare):

- `'notification'` → `(notification)`: emitted in block-index order for each newly delivered valid
  selected block, with `{ id, time, type, title, body, data, priority }` (no `read` field). Attach
  listeners before `listen()` so catch-up events are not missed.
- `'warning'` → `(warning)`: `{ code, message, index }` for skipped malformed, unsupported, or
  oversized remote blocks. Skipped blocks still advance the delivery cursor and are never
  delivered, listed, counted, or markable.

#### Read state and crash behavior

Delivery and read state are separate local cores under receiver storage. Clean `close()`/restart
is duplicate-free and preserves read state. Read state is local to each receiver device and is
never sent to the sender. If the process crashes after emitting a notification but before its
delivery record is persisted, that notification may be emitted again on the next start
(at-least-once across crashes). Corrupted local state fails `ready()` with `INVALID_CURSOR` or
`INVALID_READ_STATE`.

#### Core error codes

Operational errors are `Error` instances with a stable `.code`.

| Code | Meaning |
| --- | --- |
| `INVALID_STORAGE` | Missing/invalid storage or options argument |
| `INVALID_KEY` | Receiver key is not 64 hex characters or 32 bytes |
| `INVALID_TYPES` | Invalid `types` array, or `types` on a sender |
| `INVALID_NOTIFICATION` | Invalid `send()` input or oversized encoded notification |
| `INVALID_LIST_OPTIONS` | Invalid `list()` options, type, or limit |
| `INVALID_ID` | Malformed ID or ID from another core |
| `NOTIFICATION_NOT_FOUND` | ID has not been delivered to this receiver |
| `INVALID_CURSOR` | Corrupted local delivery ledger |
| `INVALID_READ_STATE` | Corrupted local read-state ledger |
| `NOT_READY` | Method called before `ready()` resolved |
| `NOT_WRITABLE` | `send()` on a receiver |
| `NOT_RECEIVER` | `markAsRead`/`unreadCount`/`list` on a sender |
| `CLOSED` | Instance is closed |

Malformed remote blocks use warning codes such as `INVALID_FORMAT`, `INVALID_JSON`,
`UNSUPPORTED_VERSION`, `OVERSIZED_BLOCK`, `ID_MISMATCH`, `INVALID_TYPE`, `INVALID_TITLE`,
`INVALID_BODY`, `INVALID_PRIORITY`, `INVALID_DATA`, and `INVALID_TIME`.

### Helper: `require('hypernotification/helper')` (Node-only)

| Function | Parameters | Returns | Notes |
| --- | --- | --- | --- |
| `enable(props, options?)` | `props`: `{ key, appId, appName?, icon?, types?, appStorage? }` | `Promise<Object>`: status or install result fields plus `enabled: true`, `changed`, and `state: 'active'` | Validates before writing; starts one helper and login startup; unchanged options are a no-op; changed options update/restart the same helper while keeping receiver storage |
| `disable(props, options?)` | `props`: `{ appId?, purge? }`; `purge` default `false` | `Promise<UninstallResult & { enabled: false }>` | Stops helper, removes config/startup; receiver storage kept unless `purge: true`; omitted `appId` targets the legacy helper |
| `status(props, options?)` | `props`: `{ appId? }` | `Promise<Status>` | Read-only; reports `state` (`active`/`inactive`/`not-installed`), never the full key |
| `install(input, options?)` | `input`: `{ key, types?, appStorage?, appId?, appName?, icon? }` | `Promise<InstallResult>` | Low-level install; same validation; `appName`/`icon` require `appId` |
| `stop(input, options?)` | `input`: `{ appId? }` | `Promise<StopResult>` | Stops daemon only; keeps config, startup, and storage |
| `uninstall(input, options?)` | `input`: `{ appId?, purge? }` | `Promise<UninstallResult>` | Removes startup/config; `purge: true` deletes receiver storage |

Helper `enable` properties:

| Property | Required | Default | Rules |
| --- | --- | --- | --- |
| `key` | yes | — | Exactly 64 hex characters (case-insensitive); use `sender.key` |
| `appId` | yes | — | 1–64 characters, lowercase `[a-z0-9-]`, starts/ends with `[a-z0-9]`; rejects `default` and Windows device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`) |
| `appName` | no | OS default | Non-empty UTF-8, ≤ 64 UTF-8 bytes, no leading/trailing whitespace, no control/bidi/line-break characters, no `<>:"/\|?*`, no trailing dot/space, not a device name; shown as subtitle on macOS |
| `icon` | no | OS default | Absolute local `.png` path (no URLs), readable regular file, non-empty, PNG signature, ≤ 1,048,576 bytes; copied into helper-owned storage |
| `types` | no | all types | Array of ≤ 128 valid type strings; duplicates removed; `[]` receives none |
| `appStorage` | no | none | Absolute app storage path; must not equal, contain, or be inside helper storage (`HELPER_STORAGE_CONFLICT`) |

`Status` includes `state`, `installed`, `keySummary`, `storage`, `types`, `appStorage`,
`configPath`, `configStatus`, and OS-specific startup paths (`unitPath` on Linux, `startupPath`/
`startupCommand` on Windows, `startupPath`/`plistPath`/`label` on macOS); per-app status also
includes `appId`, `appName`, and `identity` (`custom` or `fallback`). The second argument to
helper functions is for advanced/test overrides (`env`, `paths`, `pathApi`, `runSystemctl`,
`runCommand`, `spawn`, `isProcessRunning`, `nodePath`, `daemonPath`, `uid`, `platform`, `adapter`,
`daemonEnv`, `versions`); normal apps do not need it.

Helper validation and operational errors include `INVALID_HELPER_CONFIG`, `INVALID_APP_ID`,
`INVALID_APP_NAME`, `INVALID_ICON`, `HELPER_STORAGE_CONFLICT`, `HELPER_CONFIG_NOT_FOUND`,
`INVALID_SERVICE_OPTIONS`, `SERVICE_COMMAND_FAILED`, `POPUP_IDENTITY_FAILED`,
`STARTUP_COMMAND_TOO_LONG`, `NOTIFY_FAILED`, and `UNSUPPORTED_PLATFORM`. Full return fields and
error details are in [docs/api-reference.md](docs/api-reference.md#helper-api).

### Helper CLI

```sh
node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>] \
  [--app-id <id> [--app-name <name>] [--icon <absolute-png-path>]]
node helper/cli.js stop [--app-id <id>]
node helper/cli.js status [--app-id <id>]
node helper/cli.js uninstall [--app-id <id>] [--purge]
node helper/cli.js help
```

The same CLI is available as `npx hypernotification-helper ...` or
`node node_modules/hypernotification/helper/cli.js ...` from a consuming app. `install` requires
`--key`; `--app-name` and `--icon` require `--app-id`; `--types` is comma-separated with no empty
entries; `--purge` takes no value. Invalid flags print usage plus
`hypernotification helper: <message> [CODE]` and exit with code 1. See
[CLI reference](docs/api-reference.md#helper-cli).

## Integration

- **Node.js backend/app:** use `require('hypernotification')` for sending/receiving and
  `require('hypernotification/helper')` in the same Node process for persistent desktop popups.
  Persist the sender storage directory and share `sender.key` with receivers. `helper.enable()`
  does not affect the core receiver's storage or read state.
- **Frontend/browser:** the package is CommonJS for Node/Bare, and the helper is Node-only with
  `node:*` imports. Do not require either from a browser page. Expose notifications to a frontend
  through your backend (HTTP/WebSocket/SSE) or through an Electron preload/IPC bridge.
- **Electron:** the bundled example runs the core package in a Bare worker, forwards messages over
  `FramedStream(Bare.IPC)` to the Electron main process, uses Electron `Notification` while the
  app is running, and updates the renderer inbox through a preload bridge. For popups while the app
  is closed, call `helper.enable()` from the Electron **main** process; when
  `process.versions.electron` is present, the helper adds `ELECTRON_RUN_AS_NODE=1` only to the
  background daemon environment. If your app disables Electron's `runAsNode` fuse, pass a real
  Node 20+ `nodePath` and an unpacked `daemon.js` as `daemonPath` in the helper options. Packaged
  Electron apps and the real Electron runtime are **not tested** in this repository.
- **Bare / hello-pear-electron worker:** the core `require('hypernotification')` works in Bare and
  does not load helper code. `require('hypernotification/helper')` is Node-only.
- **Other apps and event routing:** map your app events to `sender.send({ type, title, body, data,
  priority })`; receivers route `notification` events to an inbox, badge, toast, or domain logic.
  See the [Integration guide](docs/integration-guide.md).

## Cross-Platform Setup and Testing

Full OS-by-OS commands, helper setup, and verification steps are in
[docs/cross-platform-setup.md](docs/cross-platform-setup.md).

### Common commands

Prerequisites: Git, Node.js 20+, npm. Then clone, install, and test:

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
```

There is no build command; run demos directly:

```sh
node examples/sender.js
node examples/receiver.js <sender-key> [type ...]
```

### Shell-specific quick commands

**Windows PowerShell:**

```powershell
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
$env:HYPERNOTIFICATION_STORAGE = Join-Path $env:TEMP 'hypernotification-sender'
node examples/sender.js
# Second PowerShell window:
node examples/receiver.js <sender-key> message
```

**Windows Command Prompt (CMD):**

```bat
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
set HYPERNOTIFICATION_STORAGE=%TEMP%\hypernotification-sender
node examples\sender.js
rem Second CMD window:
node examples\receiver.js <sender-key> message
```

**Linux / macOS (Bash or Zsh):**

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
HYPERNOTIFICATION_STORAGE=/tmp/hypernotification-sender node examples/sender.js
# Second terminal:
node examples/receiver.js <sender-key> message
```

### Platform notes and verification status

| Area | Linux | Windows (native) | macOS |
| --- | --- | --- | --- |
| Core package (Node 20+) | Cross-platform Node code | Cross-platform Node code; helper flow verified on real Windows | Cross-platform Node code |
| Desktop popup | Implemented with `notify-send`; **not tested on a real Linux desktop**; WSL2 test failed because notification service did not start | **Tested on real Windows and working** | Implemented with `/usr/bin/osascript`; **not tested on a real Mac** |
| Login startup | `systemd --user` unit; not tested on real Linux desktop | `HKCU\...\Run` value; **tested on real Windows and passed** after sign-in | User LaunchAgent; **not tested on a real Mac** |
| Custom app name/icon | `notify-send --app-name`/`--icon` (fake-runner tests) | Registry `DisplayName` + `IconUri`; **verified on real Windows**, including two apps | `appName` shown as notification subtitle; sender name/icon cannot be customized with `osascript`; icon stored but not displayed |

Linux helper startup assumes a desktop session with `systemd --user` and a notification daemon
reachable by `notify-send`. macOS helper uses modern `launchctl` commands (`bootstrap`, `bootout`,
`print`); check `man launchctl` on your Mac before installing. For detailed OS setup, see
[docs/cross-platform-setup.md](docs/cross-platform-setup.md).

## Testing Your Own System

There are two different things to test:

1. **The package itself:** run `npm test` in the repository. Tests use `brittle`, isolated temporary
   storage, a local loopback HyperDHT test network, and fake OS runners/popup commands. They do
   not depend on the public network, show real popups, register startup entries, or touch the real
   registry/systemd/LaunchAgents.
2. **Your application integration:** run your app with isolated sender/receiver storage folders,
   send notifications, and verify delivery, restart behavior, catch-up, type filters, unread
   count, and read state. For desktop helper integration, call `enable`, check `status`, send a
   test notification, and clean up with `disable`/`uninstall` (use `purge: true` only when you want
   to delete stored notifications). Remember that helper install really changes per-user startup
   and starts a daemon; `HYPERNOTIFICATION_HELPER_HOME` redirects paths but does not prevent OS
   startup/service commands.

See [docs/testing.md](docs/testing.md) for integration test patterns, safe helper testing, and
manual verification checklists.

## Troubleshooting and FAQ

More detailed fixes and exact error codes are in [docs/troubleshooting.md](docs/troubleshooting.md).

| Symptom | Likely cause and fix |
| --- | --- |
| No notifications arrive from a new sender | Each sender storage folder has its own key. Reuse the sender folder and pass the current `sender.key`. Compare the start of `status.keySummary` with the key used by the helper; re-run `enable()` with the new key. |
| `INVALID_ICON` | Check the path is absolute and ends in `.png`, exists, is a regular file, starts with the PNG signature, and is ≤ 1 MiB. Error messages include the path. |
| `INVALID_APP_ID` / `INVALID_APP_NAME` | Follow the lowercase `[a-z0-9-]` app-id rules; remove leading/trailing whitespace, reserved Windows characters, control/bidi characters, and reserved device names. |
| `HELPER_STORAGE_CONFLICT` | Helper storage and `appStorage` must be separate; neither may equal or contain the other. |
| `INVALID_HELPER_CONFIG` | Check required `key` (64 hex) and `appId`, allowed fields, `types` array, and JSON config fields. |
| Helper seems offline / old notifications repeat | Check `helper.status({ appId })`; call `enable()` again if not active. Reuse the same `appId` to keep storage and cursor; a new `appId` starts empty and may pop recent history. |
| Nothing on WSL2 or Linux | Real Linux desktop popup/login startup are untested; WSL2 needs a running notification service and `systemd --user`. Test on a real desktop where `notify-send` works. |
| macOS sender shows `osascript`/Script Editor | AppleScript `display notification` cannot set sender name/icon; `appName` becomes the subtitle. Check System Settings → Notifications permissions. |
| Electron helper fails to start | A disabled `runAsNode` fuse makes Electron ignore `ELECTRON_RUN_AS_NODE`; keep the fuse enabled or pass a real Node 20+ `nodePath` and unpacked `daemonPath`. Packaged Electron is untested. |
| `STARTUP_COMMAND_TOO_LONG` on Windows | `HKCU\...\Run` commands have a 260-character limit. Move the app/node_modules to a shorter path or adjust `nodePath`/`daemonPath`. |
| Notification sent while receiver/helper was offline never appears | Catch-up requires the sender or another peer holding those blocks to be online. Keep a peer online and retry. |
| `SERVICE_COMMAND_FAILED` / `NOTIFY_FAILED` / `UNSUPPORTED_PLATFORM` | Check the OS commands (`systemctl --user`, `reg.exe`, `launchctl`, `notify-send`, PowerShell) and supported platforms (`linux`, `win32`, `darwin`). Popup failures are logged and do not stop the helper daemon. |

## Contributing and Development

See [docs/contributing.md](docs/contributing.md) for the full workflow.

- **Structure:** core in `index.js` and `src/`, helper in `helper/`, examples in `examples/`, tests
  in `test/`, maintained documentation in `docs/`.
- **No build or lint script:** `package.json` defines only `npm test`
  (`brittle-node test/*.test.js`). Keep runtime code CommonJS and keep `src/` free of `node:*`
  built-ins and helper code; `test/module.test.js` enforces the CommonJS/no-`node:` rules.
- **Changes:** add/update tests under `test/*.test.js`, run `npm test`, and update docs for any
  public behavior change. Do not weaken existing tests.
- **Verify packaging/docs:** `npm pack --dry-run` checks included files, and `git diff --check`
  catches whitespace errors.
- **Submit:** create a branch, commit focused changes, push to your fork or the repository, and
  open a pull request with a summary and test results. Do not commit generated data
  (`hypernotification-data/`, logs).

## Additional Information

- **Version:** `0.1.0` (see [CHANGELOG.md](CHANGELOG.md))
- **License:** MIT (declared in `package.json`)
- **Repository:** <https://github.com/swargsoft/hypernotify>
- **Runtime requirements:** Node.js `>=20`; CommonJS; Bare optional for the core package;
  helper Node-only and limited to `linux`, `win32`, and `darwin`
- **Examples:** [terminal sender](examples/sender.js), [terminal receiver](examples/receiver.js),
  [Electron example](examples/electron/README.md)
- **Existing supplemental guide:** [USAGE.md](USAGE.md)

### Limitations and current verification status

- Notifications are stored as **plaintext** Hypercore blocks; anyone with the public key can read
  and replicate them. Payload encryption is not included.
- Only the holder of the sender's writable storage/secret can append. There is no central server,
  accounts, sender identity, edit/delete/expiry, read receipts, delivery acknowledgements, or
  receiver-to-receiver messaging.
- Read state is local per receiver device and is not synced. The background helper has its own
  storage/cursor/read state and does not share them with the app, so the app and helper receive
  independently.
- The public DHT exposes normal Hyperswarm metadata/IP participation; pass a local `dht` node for
  private or test networks.
- `time` comes from the sender's clock and is informational; block index defines order.
- Catch-up requires the sender or another online peer holding the missing blocks.
- Mobile blind-push support is not included. Native OS CI is not added yet.
- **Real-environment verification:** Windows popup, Windows login startup, and Windows custom
  registry identity (including two isolated apps) were tested on real Windows and passed. Linux
  desktop popup/login startup have **not been tested on a real Linux desktop** (WSL2 failed
  because the notification service did not start). The macOS adapter is covered by fake-runner
  tests only and has **not been tested on a real Mac**. Packaged Electron apps and the
  `ELECTRON_RUN_AS_NODE` startup flow are covered by fake-runner tests only, **not tested in a real
  Electron app**. Do not treat fake-runner tests on one host as proof of untested OS flows.

## Documentation Index

- [Documentation home](docs/index.md)
- [Installation](docs/installation.md)
- [Quick Start](docs/quick-start.md)
- [API Reference](docs/api-reference.md) — complete core, helper, CLI, and config reference
- [Desktop Helper Guide](docs/helper-guide.md) — per-app isolation, paths, startup, OS behavior
- [Integration Guide](docs/integration-guide.md) — Node, frontend/browser, Electron, Bare, event routing
- [Cross-Platform Setup and Testing](docs/cross-platform-setup.md) — Windows PowerShell/CMD, Linux/macOS Bash/Zsh
- [Testing Guide](docs/testing.md) — package tests, app integration tests, manual verification
- [Troubleshooting and FAQ](docs/troubleshooting.md)
- [Architecture](docs/architecture.md)
- [Contributing and Development](docs/contributing.md)
- [Simple Usage Guide](USAGE.md) · [Changelog](CHANGELOG.md) ·
  [Electron Example](examples/electron/README.md)
