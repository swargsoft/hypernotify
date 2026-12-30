# hypernotification

Peer-to-peer notifications built on **Hyperswarm**, **Corestore**, and **Hypercore**.

A sender owns a signed append-only Hypercore and shares its public key. Receivers subscribe to
that key, discover peers over Hyperswarm, and receive validated notifications live or catch up
on notifications appended while they were offline.

- **CommonJS** package: `const Hypernotification = require('hypernotification')`
- Runs in **Node.js** (20+), **Bare**, and the **hello-pear-electron** Bare worker
- Versioned v1 notification schema with `type`, `title`, `body`, `data`, `priority`, plus
  package-generated `id` and `time`
- Receiver type filters (`types`)
- Local delivery ledger/cursor and separate local read state
- `markAsRead(id)`, `unreadCount()`, `list({ type, limit })`
- Separate background desktop helper under `helper/` with its own storage, Linux, native
  Windows, and macOS adapters, and platform selection by OS
- Simple app-facing helper calls: `await helper.enable({ key, appId, appName, icon, types })`,
  `await helper.status({ appId })`, and `await helper.disable({ appId })`
- Terminal examples and an Electron desktop-popup example

**New to the package?** Start with [USAGE.md](USAGE.md): install, sender code, receiver code,
turning desktop notifications on and off from app code, every option, an Electron example,
OS support, and common problems.

## Important: catch-up availability

Receivers catch up on missed notifications only when the **sender**, or another peer that
already has a copy of the missing blocks, is **online**. If the sender and every peer holding
the missing blocks are offline, a receiver cannot download those notifications until one of
them returns. Hypercore replication downloads blocks from connected peers; it does not use a
central server.

## Install

### Use as a dependency

```sh
npm install hypernotification
```

### Clone and run it on your own machine

These steps let anyone clone the repository and run a sender and receiver locally.

**Requirements:** Git, Node.js 20 or newer, and npm. Bare is optional; you only need it if you
plan to embed the package in a Bare application.

1. **Clone the repository** (replace the URL with your repository's URL):

   ```sh
   git clone <repository-url> hypernotification
   cd hypernotification
   ```

2. **Install dependencies:**

   ```sh
   npm install
   ```

3. **Run the test suite** to confirm your local setup works:

   ```sh
   npm test
   ```

4. **Start the sender** in terminal 1:

   ```sh
   node examples/sender.js
   ```

   The sender prints a key such as:

   ```text
   Sender key: 0123456789abcdef... (64 hex characters)
   ```

5. **Start a receiver** in terminal 2 from the same repository folder. Copy the
   sender key from step 4:

   ```sh
   node examples/receiver.js <sender-key>
   ```

   To receive only selected notification types, pass them after the key:

   ```sh
   node examples/receiver.js <sender-key> message build.finished
   ```

6. **Send a notification:** type a message in terminal 1 and press Enter. The
   receiver prints it in terminal 2. Restart the receiver with the same storage
   directory to confirm old notifications are not shown again; notifications sent
   while it was offline are caught up when it reconnects.

By default the examples store data in `./hypernotification-data/`. Set
`HYPERNOTIFICATION_STORAGE` to a different directory to use another location. Stop either
example with `Ctrl+C` for a clean shutdown. The examples use the default public Hyperswarm DHT;
pass a local HyperDHT node through the `dht` option in your own code for an isolated network.

### Use the cloned package from another project

From your other project's folder, install the local clone by path:

```sh
npm install ../hypernotification
```

Or create an installable tarball inside the clone:

```sh
npm pack
```

Then install that tarball from your other project:

```sh
npm install ../hypernotification/hypernotification-0.1.0.tgz
```

CommonJS is the supported public loading path:

```js
const Hypernotification = require('hypernotification')
```

There is no ESM package entry. The package omits `"type": "module"` and maps its exports to the
same CommonJS entry for `require`, `bare`, `node`, and `default` conditions.

## Quick start

### Sender

```js
const Hypernotification = require('hypernotification')

async function main () {
  const sender = new Hypernotification('./data/sender')

  await sender.ready()
  await sender.listen()
  console.log('share this key with receivers:', sender.key)

  const notification = await sender.send({
    type: 'build.finished',
    title: 'Build finished',
    body: 'All checks passed.',
    data: { branch: 'main' },
    priority: 'high'
  })
  console.log('sent', notification.id, notification.time)
}

main().catch(console.error)
```

Keep the sender process (or another peer with a copy) online when receivers need to catch up.

### Receiver

```js
const Hypernotification = require('hypernotification')

async function main () {
  const receiver = new Hypernotification('./data/receiver', {
    key: process.argv[2], // 64-character sender key printed above
    types: ['build.finished', 'message'] // omit for all types; [] receives none
  })

  receiver.on('notification', (notification) => {
    console.log(notification.id, notification.type, notification.title)
    // Delivered notifications are unread until marked locally:
    // await receiver.markAsRead(notification.id)
  })

  receiver.on('warning', (warning) => {
    console.warn('skipped invalid block:', warning)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('unread:', await receiver.unreadCount())
  console.log('recent:', await receiver.list({ type: 'build.finished', limit: 10 }))

  // Later: await receiver.close()
}

main().catch(console.error)
```

## API

### `new Hypernotification(storage, options?)`

- `storage` (**required**): a non-empty directory path string or a Corestore-compatible storage
  object for persistent local data. Reopening the same sender storage keeps the same key and
  history. Reopening the same receiver storage/key keeps downloaded blocks, delivery progress,
  and read state.
- `options` (optional object):
  - `key`: receiver subscription key, as a 64-character hex string or 32-byte
    `Uint8Array`/`Buffer`. When omitted, the instance is a **sender** and opens/creates the
    writable named notification core in `storage`. When supplied, the instance is a
    **receiver** and opens that core read-only. Invalid keys reject `ready()` with
    `INVALID_KEY`.
  - `types`: receiver-only type filter. An array of up to 128 valid type strings; duplicates
    are removed. Omitted means receive all types; `[]` receives none. Supplying `types` on a
    sender or passing an invalid array rejects `ready()` with `INVALID_TYPES`.
  - `dht`: advanced option; a HyperDHT-compatible node passed to Hyperswarm. When omitted,
    Hyperswarm creates its own DHT node using public network defaults. The package owns and
    closes a supplied `dht` during `close()`, so do not share one node between instances.

A sender `send()`s; a receiver listens, receives, lists, counts unread notifications, and marks
notifications read. Calling `send()` on a receiver rejects `NOT_WRITABLE`. Calling
`markAsRead()`, `unreadCount()`, or `list()` on a sender rejects `NOT_RECEIVER`.

### `instance.key`

`null` before `ready()` resolves. Afterwards, the lowercase 64-character hex public key of the
sender core. For a sender this is stable across restarts using the same storage. For a receiver
it is the normalized subscription key supplied in `options.key`.

### `await instance.ready()`

Opens the Corestore and notification core. Receivers also load their local delivery ledger and
read-state ledger. Idempotent: repeated or concurrent calls share one readiness operation.
Does not start network discovery; call `listen()` for that.

Rejects with `INVALID_STORAGE`, `INVALID_KEY`, `INVALID_TYPES`, `INVALID_CURSOR` (corrupted
delivery ledger), `INVALID_READ_STATE` (corrupted read state), `CLOSED`, or storage errors.

### `await instance.listen()`

Requires `ready()` to have resolved first; otherwise rejects `NOT_READY`. Joins Hyperswarm on the
core's discovery key and replicates the Corestore over every connection.

- Sender: joins as server only (`server: true, client: false`) and waits for the topic announce.
- Receiver: joins as both server and client (`server: true, client: true`) so it can discover
  peers and serve blocks it already has to other receivers, even if the original sender is
  offline.

Idempotent for repeated/concurrent calls. Attach `'notification'` and `'warning'` listeners
before calling `listen()` so initial catch-up events are not missed. Catch-up runs
asynchronously after discovery starts.

### `await instance.send(input)` — sender only

Requires `ready()`. Calling `listen()` is what makes appended notifications reachable to
receivers; `send()` can be called before or after `listen()`.

`input` is a plain object accepting exactly these fields:

| Field | Required | Rules |
| --- | --- | --- |
| `type` | yes | string, 1–64 UTF-8 bytes, no ASCII control characters, no leading/trailing whitespace |
| `title` | yes | string, 1–256 UTF-8 bytes, no ASCII control characters |
| `body` | no | string, 0–4096 UTF-8 bytes; default `''`; newlines allowed |
| `data` | no | plain JSON object; default `{}`; compact serialized UTF-8 form ≤ 2048 bytes, nesting depth ≤ 8; see Data format |
| `priority` | no | `'low'`, `'normal'`, or `'high'`; default `'normal'` |

The package generates `id` (`<sender-key-hex>:<block-index>`) and `time` (UTC ISO 8601 with
milliseconds). Caller-supplied `id`, `time`, unknown keys, missing required fields, wrong
types, or invalid values reject with `INVALID_NOTIFICATION` and append nothing. Concurrent
sends are serialized in call order. Resolves to the stored public notification object (without
stored-only `v`).

Rejects with `INVALID_NOTIFICATION`, `NOT_READY`, `NOT_WRITABLE`, or `CLOSED`.

### `await instance.markAsRead(id)` — receiver only

Marks a **delivered** notification read in this receiver's local state.

- `id` must have this core's key prefix and canonical block-index suffix; otherwise rejects
  `INVALID_ID`.
- The notification must already have been delivered to this receiver (valid, type-selected,
  processed). Filtered, skipped, future, or foreign IDs reject `NOTIFICATION_NOT_FOUND`.
- Works when called from inside the `'notification'` handler for the notification being
  delivered.
- Idempotent: marking an already-read ID resolves without adding another record.
- Persists before resolving. Does not move the delivery cursor, emits no events, and sends
  nothing to the sender. Read state is local to each receiver device.

### `await instance.unreadCount()` — receiver only

Resolves to the number of delivered, valid, type-selected notifications that are not marked
read locally. Delivered notifications are unread by default. Filtered-out and skipped blocks are
not counted.

### `await instance.list(options?)` — receiver only

Resolves to an array of delivered notifications, **newest first** (descending block index),
with local read status:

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

Options:

- `type`: optional valid notification type; returns only delivered notifications of that exact
  type. A valid type not selected by this receiver returns `[]`.
- `limit`: optional integer `1`–`500`; default `50`.

Unknown options, invalid `type`, or invalid `limit` reject `INVALID_LIST_OPTIONS`. Returned
objects are fresh copies (safe to mutate). Only delivered notifications appear; filtered or
skipped blocks never do.

### `await instance.close()`

Idempotent and safe before or during `ready()`/`listen()`. Stops discovery, timers, and
replication, aborts pending remote reads, waits for already-accepted delivery/read writes and
the delivery record for any already-emitted notification, and releases swarm, DHT (when owned),
cores, and Corestore. No `'notification'` events are emitted after close begins. All public
methods reject `CLOSED` after close begins.

### Events

The instance is an EventEmitter from `bare-events`, with `.on`, `.once`, `.off`, etc. in both
Node and Bare.

- `'notification'` → `(notification)` with the public fields:
  `{ id, time, type, title, body, data, priority }`. Emitted in block index order for each newly
  delivered valid block whose type is selected. The sender does not emit its own sent
  notifications. No `read` property is included in the event object.
- `'warning'` → `(warning)` where `warning` is `{ code, message, index }`. Emitted for skipped
  invalid/unsupported/oversized remote blocks (including the old unreleased title/body-only
  draft shape). Skipped blocks still advance the delivery cursor so one bad block cannot wedge
  the stream; they are never listed, counted unread, or markable.

## Data format (v1)

Each notification is one UTF-8 JSON Hypercore block in a single core. Stored v1 blocks contain
exactly these fields:

```json
{"v":1,"id":"<64-char-sender-key-hex>:0","time":"2026-12-26T12:34:56.789Z","type":"build.finished","title":"Build finished","body":"All checks passed.","data":{"branch":"main"},"priority":"high"}
```

| Field | Stored type | Validation |
| --- | --- | --- |
| `v` | integer | exactly `1` |
| `id` | string | package-generated `<core public key lowercase hex>:<zero-based block index>`; max 81 bytes; canonical decimal index |
| `time` | string | package-generated ISO 8601 UTC with milliseconds `YYYY-MM-DDTHH:mm:ss.sssZ` (24 chars); must be a real calendar timestamp; informational sender wall clock, not used for ordering |
| `type` | string | required; 1–64 UTF-8 bytes; no ASCII control characters; trimmed |
| `title` | string | required; 1–256 UTF-8 bytes; no ASCII control characters |
| `body` | string | optional on send, stored as `''` if omitted; 0–4096 UTF-8 bytes |
| `data` | JSON object | optional on send, stored as `{}` if omitted; top-level plain object; compact serialized UTF-8 size ≤ 2048 bytes; nesting depth ≤ 8; only JSON strings, finite numbers, booleans, `null`, arrays, and plain objects; no cycles, `undefined`, functions, symbols, BigInt, non-finite numbers, sparse arrays, or non-plain objects; keys `__proto__`, `constructor`, and `prototype` rejected at any depth |
| `priority` | string | optional on send, stored as `'normal'` if omitted; `'low'`, `'normal'`, or `'high'` |

The total encoded block size limit is **16384 bytes (16 KiB)**, checked after canonical encoding
on send and before JSON parsing on receive. JSON escaping counts toward this limit. Version 1
decoding requires the exact field set above; malformed or old draft-shape blocks are skipped
with `'warning'`. Stored v1 blocks remain readable in future 0.1.x releases; compatibility is
covered by fixture tests.

Ordering and identity come from the block index (also the `id` suffix); `time` is display
metadata from the sender clock. IDs are unique per sender core and globally unique via the key
prefix.

## Delivery cursor vs. read state

Two separate local state cores are maintained per receiver under its storage directory:

1. **Delivery ledger/cursor** — one small versioned record per processed source block, storing
   the block index and either the delivered notification ID or `null` for filtered/skipped
   blocks. The cursor advances sequentially. This determines what has been delivered and
   prevents re-emitting notifications after a clean restart.
2. **Read state** — a separate local ledger of delivered notification IDs explicitly marked with
   `markAsRead(id)`. Delivery does **not** mark anything read. `unreadCount()` and
   `list().read` combine delivery records with local read state.

Type filters apply when each block is processed: a block of an unselected type is recorded as
`null` (not delivered), advances the cursor, and is not retroactively delivered if you later
restart with a wider filter. Use fresh receiver storage to replay history with a new filter.
Skipped malformed/unsupported blocks are recorded the same way and are never delivered.

Read state is local to each receiver device; it is never written to the notification core,
never sent to the sender, and different receivers have independent read state for the same
notification ID. Corrupted local state fails closed on `ready()` (`INVALID_CURSOR` or
`INVALID_READ_STATE`) instead of silently replaying or skipping history.

### Crash semantics

Clean close/restart is duplicate-free for delivery and preserves read state. Across an abrupt
process crash between emitting a notification and persisting its delivery record, that one
notification may be emitted again on the next start (at-least-once across crashes). Read-state
records are idempotent by ID.

## Errors

Operational failures reject with an `Error` carrying a stable `.code`:

| Code | Meaning |
| --- | --- |
| `INVALID_STORAGE` | missing/invalid storage argument or options object |
| `INVALID_KEY` | receiver key is not 64 hex chars or 32 bytes |
| `INVALID_TYPES` | invalid `types` array, or `types` supplied to a sender |
| `INVALID_NOTIFICATION` | invalid `send()` input or oversized encoded notification |
| `INVALID_LIST_OPTIONS` | invalid `list()` options, type, or limit |
| `INVALID_ID` | malformed ID or ID belonging to another core |
| `NOTIFICATION_NOT_FOUND` | ID was not delivered to this receiver |
| `INVALID_CURSOR` | corrupted local delivery ledger |
| `INVALID_READ_STATE` | corrupted local read-state ledger |
| `NOT_READY` | method called before `ready()` resolved |
| `NOT_WRITABLE` | `send()` called on a receiver |
| `NOT_RECEIVER` | read/list/unread method called on a sender |
| `CLOSED` | instance closed |

Malformed remote blocks are reported through `'warning'`, never through `'notification'`.
Background network failures are contained; startup/storage failures reject `ready()`/`listen()`.

## Runtime support (Node, Bare, hello-pear-electron)

- **Node.js 20+**: CommonJS `require` package. `examples/sender.js` and `examples/receiver.js`
  run with Node.
- **Bare**: same CommonJS entry via `require`; source files use no `node:*` built-ins. Bare treats
  `.js` as CommonJS by default.
- **hello-pear-electron Bare worker**: `workers/main.js` is CommonJS and can
  `require('hypernotification')` directly. See `examples/electron/` for worker IPC, bridge,
  renderer list/unread/mark-read UI, and a native desktop popup in the Electron main process.

## Examples

### Terminal examples

Sender (prints its key, then sends each typed line as a `message` notification):

```sh
node examples/sender.js
```

Receiver (in another terminal or laptop):

```sh
node examples/receiver.js <sender-key> [type ...]
```

Examples store data under `./hypernotification-data/` by default. Set
`HYPERNOTIFICATION_STORAGE=/path/to/dir` to choose another directory. Types can be passed as
separate arguments or comma-separated; omit them to receive all types.

### Two-laptop walkthrough (public Hyperswarm DHT)

1. On laptop A, run `node examples/sender.js`. It prints a 64-character sender key.
2. On laptop B (with internet access), run:
   ```sh
   node examples/receiver.js <sender-key> build.finished,message
   ```
   Both laptops use the public Hyperswarm DHT bootstrap network by default; no central app
   server is involved.
3. On laptop A, type a message and press Enter. Laptop B receives it live and prints the
   notification. Type more lines to send more notifications.
4. Close laptop B, type more lines on laptop A, then reopen laptop B with the same storage/key.
   Previously delivered notifications are not emitted again. Missed notifications catch up
   **only while laptop A (or another peer holding those blocks) is online**.
5. Stop both; restart with the same storage to confirm the sender key and history remain and
   the receiver's delivery cursor and read state persist.

### Electron desktop-popup example

See [`examples/electron/README.md`](examples/electron/README.md). It follows the
`hello-pear-electron` layout: Bare worker ↔ `FramedStream(Bare.IPC)` ↔ Electron main process ↔
preload bridge ↔ renderer. When the worker forwards a notification, Electron main shows a
desktop popup using Electron's `Notification` API and updates the in-app inbox.

### Background helper (desktop popups while the app is closed)

The background helper is a separate receiver process with its **own storage**. It never opens the
app's receiver storage, and the app never opens the helper's storage. A separate platform adapter
is selected automatically from the OS: Linux (`systemd --user` + `notify-send`), native Windows
(`HKCU` Run startup + WinRT toast via built-in Windows PowerShell 5.1), or macOS (per-user
LaunchAgent + `/usr/bin/osascript` `display notification`). The macOS adapter is implemented but
**not tested on a real Mac**.

> Important: this repository's development did not install the helper on your machine, did not
> open real popups, and did not change any startup settings. Only run `install` if you approve
> installing the per-user login startup entry and starting the helper immediately.

#### Service commands (same on Linux, Windows, and macOS)

```sh
node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>] \
  [--app-id <id> [--app-name <name>] [--icon <absolute-png-path>]]
node helper/cli.js stop [--app-id <id>]
node helper/cli.js status [--app-id <id>]
node helper/cli.js uninstall [--app-id <id>] [--purge]
```

- `install` requires a 64-character sender key. `--types` takes a comma-separated list; omit it
  to receive all types. `--app-storage` optionally guards against overlapping app/helper storage.
- `install` validates the key/types/config, identity, and storage separation **before writing any
  file or changing startup**. Equal, nested, or reverse-nested helper/app storage is rejected with
  `HELPER_STORAGE_CONFLICT`.
- `stop` stops the running helper without deleting config, startup registration, or storage.
  `status` reports `active`, `inactive`, or `not-installed` and shows a shortened key summary and
  paths, never the full key. `uninstall` removes startup registration and config; receiver storage
  is preserved unless you pass `--purge`.
- Config files are written with mode `0600` on POSIX and restrictive per-user permissions on
  Windows (best effort). `HYPERNOTIFICATION_HELPER_HOME` overrides path resolution for isolated
  tests.
- **Omitted identity options keep the original single helper exactly as before:** no `--app-id`,
  `--app-name`, or `--icon` means the legacy paths, config, startup entry, PID, output, and popup
  behavior are unchanged.

#### Per-app helper identity (M12)

Multiple apps can each run their own isolated helper instance on the same machine by passing a
validated `--app-id`. `--app-name` (display name) and `--icon` (absolute local PNG path) are
optional branding options and require `--app-id`; a named app without branding stays isolated but
uses the fallback popup identity. Without `--app-id`, `stop`/`status`/`uninstall` operate only on
the legacy helper; with `--app-id`, they operate only on that named app.

The same options are available from Node code (`require('hypernotification/helper')`, Node-only;
core `require('hypernotification')` does not load helper code):

```js
const helper = require('hypernotification/helper')

await helper.install({
  key: senderKey,
  types: ['message'],
  appId: 'my-app',
  appName: 'My App',
  icon: '/absolute/path/to/my-app-icon.png'
})
await helper.status({ appId: 'my-app' })
await helper.stop({ appId: 'my-app' })
await helper.uninstall({ appId: 'my-app', purge: false })
```

Validation (stable errors; no files/startup/process changes on failure):

- `--app-id` (`INVALID_APP_ID`): 1–64 characters, lowercase ASCII `[a-z0-9-]`, starts/ends with
  `[a-z0-9]`. Dots, underscores, uppercase, spaces, path separators, control characters, Windows
  device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`), and `default` are
  rejected.
- `--app-name` (`INVALID_APP_NAME`): non-empty UTF-8 display name, at most 64 UTF-8 bytes, no
  leading/trailing whitespace, no control/line-break/bidi characters, no path separators or
  Windows filename-reserved characters, no trailing dot/space, and not a reserved device name.
- `--icon` (`INVALID_ICON`): absolute local `.png` path (no URLs, relative paths, directories, or
  control/NUL characters), readable, non-empty, valid PNG magic bytes, at most 1 MiB. The validated
  PNG is copied into helper-owned per-app storage before use; the config stores the copied path.
- CLI missing/duplicate flags and `--app-name`/`--icon` without `--app-id` fail with
  `INVALID_CLI_ARGS`.

Each named app gets its own config, storage, PID (where applicable), startup entry/unit, and icon:

- Linux: config `$XDG_CONFIG_HOME/hypernotification-helper/apps/<app-id>/config.json`; storage
  `$XDG_DATA_HOME/hypernotification-helper/apps/<app-id>/receiver`; copied icon
  `$XDG_DATA_HOME/hypernotification-helper/apps/<app-id>/icon.png`; systemd user unit
  `$XDG_CONFIG_HOME/systemd/user/hypernotification-helper-<app-id>.service`. `notify-send`
  receives `--app-name=<app-name>` and `--icon=<copied-path>` when configured, as argument arrays
  without a shell.
- Windows: config `%APPDATA%\hypernotification-helper\apps\<app-id>\config.json`; storage
  `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\receiver`; PID
  `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\helper.pid`; copied icon
  `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\icon.png`; Run value
  `HypernotificationHelper-<app-id>` (legacy value remains `HypernotificationHelper`). Custom
  identity registers the per-app AUMID `Hypernotification.Helper.<app-id>` under
  `HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>` with `DisplayName`
  and/or `IconUri` (the copied PNG path) via `reg.exe` argument arrays (no shell), verifies the
  values by readback, and uses `CreateToastNotifier(<aumid>)`. No Start-menu shortcut is created.
  If custom identity registration fails, install rolls back and reports `POPUP_IDENTITY_FAILED`.
  At notification time, a missing identity key/icon or a failing custom toast retries once with
  the built-in Windows PowerShell AUMID and logs `POPUP_IDENTITY_FALLBACK` without stopping the
  daemon; an empty `ToastNotifier.Setting` is not treated as a failure. Uninstall/reinstall removes
  only that app's config, PID, Run value, identity registry key, copied icon, and (with `--purge`)
  storage; other apps and the legacy helper are untouched.
- macOS: config `~/Library/Application Support/hypernotification-helper/apps/<app-id>/config.json`;
  storage `~/Library/Application Support/hypernotification-helper/apps/<app-id>/receiver`; copied
  icon `~/Library/Application Support/hypernotification-helper/apps/<app-id>/icon.png`; LaunchAgent
  `~/Library/LaunchAgents/hypernotification-helper-<app-id>.plist` with unique `Label`
  `hypernotification-helper-<app-id>` (legacy label: `hypernotification-helper`). `--app-name` is
  shown as the notification subtitle; `--icon` is validated and copied per app but **cannot** be
  shown as the Notification Center sender icon (see macOS behavior below).

Windows registry identity (`DisplayName` + `IconUri` PNG) was confirmed in a direct real-Windows
test to display the custom name/icon on a toast. The user then tested two apps with custom identity
on real Windows using the PowerShell steps below and it worked; the full two-app helper flow is
verified on real Windows. Linux popup testing remains unverified on a real desktop (WSL2 failed
because the notification service did not start). The macOS adapter is implemented with fake
runner tests only and is **not tested on a real Mac**.

#### Linux behavior

- Paths by default:
  - config: `$XDG_CONFIG_HOME/hypernotification-helper/config.json`
    (default `~/.config/hypernotification-helper/config.json`)
  - helper storage: `$XDG_DATA_HOME/hypernotification-helper/receiver`
    (default `~/.local/share/hypernotification-helper/receiver`)
  - service unit: `$XDG_CONFIG_HOME/systemd/user/hypernotification-helper.service`
    (default `~/.config/systemd/user/hypernotification-helper.service`)
- The generated unit uses an absolute Node executable, the absolute `helper/daemon.js` path,
  quoted `ExecStart` arguments (so paths with spaces work), and `WantedBy=default.target`. It runs
  `systemctl --user daemon-reload`, enables the unit, then starts it (`restart` on reinstall).
- Popups use `notify-send` with argument arrays (no shell); urgency maps `low → low`,
  `normal → normal`, `high → critical`.
- **Login and WSL caveat:** `WantedBy=default.target` starts the service when the
  `systemd --user` manager starts at Linux login. On WSL2, WSL must already be running, and the
  user systemd session must be available; starting WSL automatically at Windows login and
  enabling linger or other system-level startup settings are separate Windows/system changes not
  performed by this package. Use `node helper/cli.js uninstall` to remove the service/config.
- **Verification status:** Linux popup on WSL2 failed (notification service did not start). Not
  tested on a real Linux desktop.

#### Native Windows behavior (no WSL required)

The helper runs as a native Windows Node process. It does not use WSL, `systemd`, or
`notify-send`, and its per-user startup entry does not require administrator elevation.

- Paths by default:
  - config: `%APPDATA%\hypernotification-helper\config.json`
  - helper storage: `%LOCALAPPDATA%\hypernotification-helper\receiver`
  - PID file: `%LOCALAPPDATA%\hypernotification-helper\helper.pid`
  - login startup: `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value
    `HypernotificationHelper`
- **Popups:** native Windows WinRT toast via
  `Windows.UI.Notifications.ToastNotificationManager` / `ToastNotification` with `ToastGeneric`
  XML, invoked from built-in Windows PowerShell 5.1 (`powershell.exe`) without a shell. The
  legacy/default identity and fallback is the built-in Windows PowerShell AppUserModelID
  `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`, and no
  shortcut is created. Notification title/body are passed through environment variables, not
  interpolated into command arguments, and inserted as XML text nodes so quotes, `<`, `&`,
  Unicode, and newlines are safe. Title/body fallback matches Linux behavior. Named apps with
  branding use the confirmed registry identity described above (DisplayName + IconUri PNG) and
  fall back to the built-in PowerShell identity on failure.
- **Logging:** the Windows notifier logs its Setting (PowerShell command, AppUserModelID, script
  path) and captures PowerShell stderr/failures. The PowerShell script writes errors to stderr
  and exits non-zero; failures are reported as `NOTIFY_FAILED`, logged, and do not stop the
  daemon. Custom identity failures log `POPUP_IDENTITY_FALLBACK` and retry with the built-in
  PowerShell identity. The legacy WinForms `NotifyIcon.ShowBalloonTip` path and the earlier
  shortcut/AUMID toast attempts were rejected after real-Windows tests showed no popup; the
  confirmed custom identity method is registry-based, not shortcut-based.
- **Login startup:** per-user `HKCU\...\Run` value containing the quoted absolute `node`,
  `helper/daemon.js`, and config paths. Windows documents a 260-character command-line limit for
  this value; `install` fails with `STARTUP_COMMAND_TOO_LONG` instead of writing an overlong
  entry. `install` also starts the daemon immediately in a detached, hidden process and records
  its PID. Reinstall stops the old PID, updates config/startup, and starts a new daemon. `stop`
  uses `taskkill.exe /PID <pid> /T /F` and removes the PID file; `uninstall` also deletes the
  `Run` value and config.
- **Verification status:** Windows popup is tested on real Windows and working. Windows login
  startup is tested on real Windows and passed: after signing back in, the popup appeared without
  running `install` again. Registry-based custom name/icon was confirmed in a direct real-Windows
  test; the user tested two apps with custom identity on real Windows and it worked, so the full
  per-app helper flow is verified on real Windows. The Windows adapter is also covered by fake
  `reg.exe`/`taskkill.exe`/`powershell.exe` tests on this Linux host.

PowerShell steps for a real Windows machine (these change your user startup entry only when you
run `install`; the clone command pulls the pushed `main` branch, so push these changes first or
point `cd` at your local copy):

```powershell
# Clone the pushed repo (adjust branch/folder if testing a local copy instead)
cd $HOME\Desktop
git clone --branch main https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification

# Install Node dependencies (this does not install the helper or change startup)
npm ci

# Run the full test suite (uses fake OS runners; no real popups or startup writes)
npm test

# In a SECOND PowerShell window in this same repo folder, start a sender, copy the
# 64-character "Sender key:" it prints, and leave it running:
# node examples/sender.js

# Back in the first PowerShell window, paste the sender key and check/install the helper
$senderKey = '<64-char-sender-key-from-sender>'
node helper/cli.js status
node helper/cli.js install --key $senderKey --types message
node helper/cli.js status

# In the sender window, type a message and press Enter; confirm a Windows toast appears
# (legacy no-app-id installs are shown as "Windows PowerShell"; use --app-id/--app-name/--icon
# to test named apps with custom registry identity).
# Check the per-user Run entry (read-only):
Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'HypernotificationHelper'

# Windows login startup is tested on real Windows and passed: after signing back in, the popup
# appeared without running install again.

# Optional: stop without removing login startup/config/storage
node helper/cli.js stop

# Remove startup entry and config (no shortcut was created); receiver storage is kept unless
# --purge is added
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge

node helper/cli.js status
```

PowerShell steps to test two isolated named apps on real Windows (these call `install` and create
per-user startup entries/registry values for `app-a` and `app-b` only; they do not touch the legacy
helper):

```powershell
# Use your local copy of this branch and install dependencies if needed
cd <path-to-hypernotification>
npm ci

# Create two small test PNG icons in TEMP (no repo files changed)
Add-Type -AssemblyName System.Drawing
function New-TestPng ([string]$path, [System.Drawing.Color]$color) {
  $bmp = [System.Drawing.Bitmap]::new(64, 64)
  $graphics = [System.Drawing.Graphics]::FromImage($bmp)
  $graphics.Clear($color)
  $graphics.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
$iconA = Join-Path $env:TEMP 'hypernotification-app-a.png'
$iconB = Join-Path $env:TEMP 'hypernotification-app-b.png'
New-TestPng $iconA ([System.Drawing.Color]::FromArgb(255, 32, 120, 220))
New-TestPng $iconB ([System.Drawing.Color]::FromArgb(255, 220, 90, 32))

# In two separate PowerShell windows, start one sender per app with SEPARATE storage,
# then copy the 64-character "Sender key:" each prints:
#   $env:HYPERNOTIFICATION_STORAGE = Join-Path $env:TEMP 'hypernotification-sender-a'
#   node examples/sender.js
#   (and 'hypernotification-sender-b' in the second window)
$keyA = '<64-char-sender-key-from-sender-A>'
$keyB = '<64-char-sender-key-from-sender-B>'

# Install both isolated helpers (no admin elevation required)
node helper/cli.js install --key $keyA --app-id app-a --app-name 'App A' --icon $iconA
node helper/cli.js install --key $keyB --app-id app-b --app-name 'App B' --icon $iconB
node helper/cli.js status --app-id app-a
node helper/cli.js status --app-id app-b

# Inspect only these two apps' identity/startup entries (read-only)
Get-ItemProperty 'HKCU:\Software\Classes\AppUserModelId\Hypernotification.Helper.app-a' | Select-Object DisplayName, IconUri
Get-ItemProperty 'HKCU:\Software\Classes\AppUserModelId\Hypernotification.Helper.app-b' | Select-Object DisplayName, IconUri
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' | Select-Object HypernotificationHelper-app-a, HypernotificationHelper-app-b

# Type a message in each sender window and press Enter. Each toast should show
# its own app name ("App A" / "App B") and icon. If a custom identity is missing
# or fails, the helper logs POPUP_IDENTITY_FALLBACK and retries with the built-in
# "Windows PowerShell" identity.

# Clean up only these two apps; the legacy helper (if any) is untouched
node helper/cli.js stop --app-id app-a
node helper/cli.js uninstall --app-id app-a --purge
node helper/cli.js stop --app-id app-b
node helper/cli.js uninstall --app-id app-b --purge
```

#### macOS behavior (not tested on a real Mac)

The helper runs as a native macOS user LaunchAgent; it does not use WSL, `systemd`, or Windows
PowerShell. It uses only Node built-ins and the built-in `/usr/bin/osascript` and `/bin/launchctl`.

- Paths by default (with `HYPERNOTIFICATION_HELPER_HOME` override for isolated tests):
  - config: `~/Library/Application Support/hypernotification-helper/config.json`
  - helper storage: `~/Library/Application Support/hypernotification-helper/receiver`
  - logs: `~/Library/Application Support/hypernotification-helper/helper.log` and `helper.err.log`
  - LaunchAgent: `~/Library/LaunchAgents/hypernotification-helper.plist` (`Label`
    `hypernotification-helper`, `RunAtLoad` `true`, `ProgramArguments` with absolute Node/daemon/config
    paths, config/plist/icon written with mode `0600`)
- Popups use `/usr/bin/osascript` `display notification` with `-e` argument arrays and no shell;
  title/body/subtitle are read from environment variables via AppleScript `system attribute`, so
  quotes, XML metacharacters, Unicode, and newlines are safe. Failures are logged and reported as
  `NOTIFY_FAILED` without stopping the daemon. Priority is not mapped to a macOS alert style.
- **Custom sender name/icon limitation:** AppleScript Standard Additions `display notification`
  accepts only body, `with title`, `subtitle`, and `sound name`; Notification Center attributes the
  banner to the notifying process (`osascript`), not to command parameters. Therefore a custom
  Notification Center sender name and icon are **not possible** with this zero-dependency approach.
  `--app-name` is shown as the subtitle, and `--icon` is validated/copied per app but not displayed.
  Changing the sender attribution would require a separate signed `.app` bundle/icon and extra
  tooling, which is not included.
- Login startup uses modern `launchctl bootstrap gui/$(id -u) <plist>` at install,
  `launchctl bootout gui/$(id -u)/<label>` for stop/uninstall, and `launchctl print
  gui/$(id -u)/<label>` for status. Apple's hosted `launchctl(1)` man page currently 404s; verify
  these subcommands against `man launchctl` in Terminal on your Mac before installing. `install`
  rolls back config/plist/icon and restores a previous LaunchAgent if bootstrap fails.
- **Verification status:** macOS adapter tests use fake `osascript`/`launchctl` runners on this
  Linux host and pass; **not tested on a real Mac** (no real popup, LaunchAgent, or logout/login
  verification yet).

Terminal steps for a real Mac (check `man launchctl` first; `install` writes a per-user LaunchAgent
and starts the helper immediately):

```sh
# From a local checkout of this branch (npm ci does not install the helper or change login items)
cd <path-to-hypernotification>
npm ci
npm test

# 1. Small popup test first (may prompt to allow Script Editor / osascript notifications)
/usr/bin/osascript -e 'display notification "Hypernotification test body" with title "Hypernotification"'

# 2. In a SECOND Terminal window, start a sender and copy the 64-character "Sender key:"
# node examples/sender.js

# Back in the first window, paste the key and install the helper
senderKey='<64-char-sender-key-from-sender>'
node helper/cli.js status
node helper/cli.js install --key "$senderKey" --types message
node helper/cli.js status
launchctl print "gui/$(id -u)/hypernotification-helper"

# 3. Type a message and press Enter in the sender window; confirm a Notification Center banner
# (sender shows as "osascript"/Script Editor; use --app-id/--app-name to see a custom subtitle).
# For a named app:
# node helper/cli.js install --key "$senderKey" --app-id app-a --app-name 'App A' --types message
# node helper/cli.js status --app-id app-a

# 4. Log out and log back in, then verify the LaunchAgent loaded automatically
launchctl print "gui/$(id -u)/hypernotification-helper"
node helper/cli.js status

# 5. Remove the LaunchAgent and config (receiver storage is kept unless --purge is added)
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge
# For the named app: node helper/cli.js uninstall --app-id app-a --purge
node helper/cli.js status
```

#### Manual run without startup registration

You can also run the daemon directly with a config file (Linux paths shown; on Windows use
absolute drive paths, e.g. `C:\Users\you\AppData\Local\hypernotification-helper\receiver`).
Helper `storage` and optional `appStorage` must not be equal or nested in either direction:

```json
{
  "v": 1,
  "key": "<64-character-sender-key>",
  "types": ["message"],
  "storage": "/home/you/.local/share/hypernotification-helper/receiver",
  "appStorage": "/home/you/hypernotification-data/app-receiver"
}
```

```sh
node helper/daemon.js --config /absolute/path/to/helper-config.json
```

Close any app receiver, send a notification, and confirm the popup appears. On Windows this
terminal shows the logged notifier Setting (PowerShell command, AppUserModelID, script path) and
any PowerShell errors. Restarting the helper with the same config and storage does not replay old
popups; sends made while it was stopped catch up when it reconnects (the sender or a peer holding
a copy must be online). Stop with `Ctrl+C` or `SIGTERM` (PowerShell: `Ctrl+C`). The helper uses
the default public Hyperswarm DHT; tests inject a local testnet DHT. Popup failures and malformed
blocks are logged and do not stop the receiver loop.

#### Tested vs. not tested (as of M12 + M10b)

| OS | Automated tests on this Linux host | CI on native OS | Real desktop popup | Real login startup install/verify |
| --- | --- | --- | --- | --- |
| Linux | Passed (local testnet + fake `notify-send`/`systemctl`), including M12 per-app identity/allocation tests | Not added yet (M10c) | **Failed on WSL2** (notification service did not start); **not tested on a real Linux desktop** | Not tested |
| Windows (native) | Fake adapter tests passed on Linux host, including M12 registry identity/fallback/isolation tests | Not added yet (M10c) | **Legacy popup tested on real Windows; working.** **Custom registry DisplayName/IconUri confirmed in a direct real-Windows test; two-app custom helper flow tested by the user on real Windows and worked** | **Tested on real Windows; passed** (after signing back in, popup appeared without running `install` again) |
| macOS | Passed (fake `osascript`/`launchctl` runners on this Linux host), including M12 per-app identity/isolation tests | Not added yet (M10c) | **Not tested on a real Mac** | **Not tested on a real Mac** |

Windows popup is tested on real Windows and working. Windows login startup is tested on real
Windows and passed: after signing back in, the popup appeared without running `install` again.
Windows custom registry identity (`DisplayName` + `IconUri` PNG) was confirmed in a direct
real-Windows test; the user tested two apps with custom identity on real Windows and it worked, so
the full two-app helper flow is verified on real Windows. Linux popup on WSL2 failed (notification
service did not start); the Linux desktop popup and login startup have **not been tested on a real
Linux desktop**. The macOS adapter is implemented and covered by fake-runner tests on this Linux
host, but has **not been tested on a real Mac**. Packaged Electron apps are untested, and the
`ELECTRON_RUN_AS_NODE` daemon startup flow is covered only by fake-runner tests on the Linux host.
Do not treat fake tests on this Linux host as proof of any untested OS flow.

## Use in your app

Install the dependency with `npm install hypernotification`. Your app creates the sender (see the
[sender example](#sender)) and passes its 64-character hex `sender.key` to the helper. Installing
the helper creates a per-user login startup entry and starts a background receiver immediately, so
only call it when that is what your app wants; uninstall/disable it when your app is removed.
`npm install` itself never starts the helper or changes startup.

See [USAGE.md](USAGE.md) for the complete developer guide with option tables, an Electron example,
OS support, and common problems.

### One call to turn notifications on, off, and check status

Use the simple app-facing functions on `require('hypernotification/helper')`:

```js
const helper = require('hypernotification/helper')

// Safe on every app start: no second helper, no repeated popups, changed options applied.
const result = await helper.enable({
  key: senderKey,
  appId: 'my-app',
  appName: 'My App',
  icon: '/absolute/path/to/my-app-icon.png',
  types: ['message']
})

const status = await helper.status({ appId: 'my-app' })
await helper.disable({ appId: 'my-app' })
```

- `enable` validates `key`, `appId`, optional `appName`/`icon`/`types`/`appStorage`, and the icon
  PNG before any write. It copies the icon, writes config/startup, and starts one helper. Calling it
  again with unchanged options is a no-op; changed options restart that same helper while keeping
  receiver storage so old notifications do not pop again.
- `disable` stops that app's helper and removes its config and startup. Receiver storage is kept
  unless `purge: true` is passed.
- `status` returns `active`, `inactive`, or `not-installed` plus a short `keySummary`, never the
  full key.

#### Electron apps

When `helper.enable` runs inside Electron (`process.versions.electron` is set),
`process.execPath` is the Electron executable, not a separate `node`. The helper sets
Electron's official `ELECTRON_RUN_AS_NODE=1` environment variable only in the background
daemon's startup entry (`systemd` unit `Environment=`, macOS LaunchAgent
`EnvironmentVariables`, or a generated PowerShell launcher for the Windows `Run` value) and in
the spawned daemon environment. The Electron app process itself is not changed. If the app
disables Electron's `runAsNode` fuse, Electron ignores the variable; pass a real Node 20+
executable as `nodePath` and an unpacked `daemon.js` as `daemonPath` in the second argument to
`enable` instead. Packaged Electron apps and this Electron flow are **not tested on a real
Electron app**; see [USAGE.md](USAGE.md#6-electron-example).

### Low-level helper functions: set app-id, name, and icon from code

`require('hypernotification/helper')` is **Node-only** (it uses `node:fs`, `node:path`, `node:os`,
and `node:child_process`), so call it from your Node or Electron main process — not from Bare, a
browser bundle, or a renderer without IPC. The core package `require('hypernotification')` does
not load helper code.

```js
const path = require('node:path')
const helper = require('hypernotification/helper')

async function installMyApp (senderKey) {
  // senderKey: 64-character hex key from your sender (await sender.ready(); sender.key)
  // icon: absolute local PNG path (<= 1 MiB); helper copies it into its own per-app storage
  const installed = await helper.install({
    key: senderKey,
    types: ['message'],                              // optional; omit to receive all types
    appId: 'my-app',                                 // required for appName/icon; [a-z0-9-], 1-64 chars
    appName: 'My App',                               // optional; non-empty UTF-8 name, <= 64 bytes
    icon: path.resolve(__dirname, 'assets', 'my-app-icon.png') // optional; absolute .png path
  })
  console.log(installed.configPath, installed.startupPath, installed.identity)

  const status = await helper.status({ appId: 'my-app' })
  console.log(status.state, status.appName, status.identity)

  await helper.stop({ appId: 'my-app' }) // stops daemon; keeps config, startup entry, and storage

  await helper.uninstall({ appId: 'my-app', purge: false }) // purge: true deletes receiver storage
}
```

`install` validates the key, types, identity, icon PNG, and storage separation **before writing
anything or changing startup**, copies the icon into helper-owned storage, registers the per-app
startup entry and (on Windows) registry identity, and starts the daemon. `stop`, `status`, and
`uninstall` with `{ appId }` touch only that app; omitting `appId` operates on the legacy single
helper. See [Per-app helper identity (M12)](#per-app-helper-identity-m12) for stable error codes
(`INVALID_APP_ID`, `INVALID_APP_NAME`, `INVALID_ICON`, `POPUP_IDENTITY_FAILED`, ...) and OS-specific
paths. Node callers can also pass platform overrides (`env`, `paths`, `nodePath`, `daemonPath`,
`adapter`, ...) as a second argument to `install`/`stop`/`status`/`uninstall`.

### Shorter CLI command

The package declares a `bin` entry:

```json
"bin": {
  "hypernotification-helper": "./helper/cli.js"
}
```

So apps that depend on `hypernotification` get a `hypernotification-helper` command in
`node_modules/.bin` (run it with `npx` or `npm exec`):

```sh
npx hypernotification-helper install --key <64-char-sender-key> \
  --app-id my-app --app-name 'My App' --icon /absolute/path/to/my-app-icon.png
npx hypernotification-helper status --app-id my-app
npx hypernotification-helper uninstall --app-id my-app
```

`--icon` must be an absolute local `.png` path (on Windows PowerShell, use
`(Resolve-Path .\assets\my-app-icon.png).Path`). Calling
`node node_modules/hypernotification/helper/cli.js ...` directly still works.

### Startup when the app folder or `node_modules` moves or is updated

`install` does not copy the helper into a central location. The per-user startup entry (Windows
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `HypernotificationHelper-<app-id>`, or
Linux systemd user unit `hypernotification-helper-<app-id>.service`) stores **absolute paths** to:

- the Node executable (`process.execPath`),
- `helper/daemon.js` inside this package (by default `node_modules/hypernotification/helper/daemon.js`),
- the helper config file under `%APPDATA%\hypernotification-helper\apps\<app-id>\config.json` or
  `$XDG_CONFIG_HOME/hypernotification-helper/apps/<app-id>\config.json`.

- **Update in place** (`npm install hypernotification@<newer>` in the same folder): the stored
  `daemon.js` path still points to the updated file, so the next start/login loads the new code.
  The already-running daemon keeps its old code until you reinstall (`install` stops the old PID
  and starts a new daemon) or restart the session. Re-run `install` after an update if the Node
  executable path changed.
- **Move the app folder or `node_modules`** (or remove/hoist the package to another path): the
  startup entry still points at the old `daemon.js` and fails at login (Windows `Run` command
  does nothing useful; the Linux systemd unit fails). Run `install` again from the new location to
  rewrite that app's startup entry (it stops the old daemon first), or `uninstall --app-id ...` to
  remove the stale entry. If your app has an installer/updater, call one of these from its
  post-install/uninstall hook.
- **Config, icon copy, and receiver storage live outside the app folder:** the validated PNG is
  copied into helper-owned storage and Windows `IconUri` points to that copy, so moving or deleting
  the original icon file does not break the identity. Helper receiver storage is kept on uninstall
  unless `purge: true` / `--purge` is used.
- On Windows, `Run` values have a 260-character command-line limit; long install paths fail with
  `STARTUP_COMMAND_TOO_LONG` instead of writing an overlong entry.

### Packaged Electron apps

**Untested:** this package has not been verified inside a packaged Electron app (asar, installer,
or Pear bundle).

- The [Electron desktop-popup example](#electron-desktop-popup-example) uses Electron's
  `Notification` API while the app is running; it does not use the background helper.
- `require('hypernotification/helper')` can be called from the **Electron main process** (Node),
  while the core `require('hypernotification')` runs in the Bare worker. From a renderer, call the
  helper through your preload/IPC bridge.
- `helper.enable(...)` detects Electron (`process.versions.electron`) and sets
  `ELECTRON_RUN_AS_NODE=1` in the daemon startup entry (`systemd` unit `Environment=`, macOS
  LaunchAgent `EnvironmentVariables`, or a generated PowerShell launcher for the Windows `Run`
  value) and in the spawned daemon environment. Electron's official docs say this starts the
  Electron executable as a normal Node.js process. The Electron app process itself is not changed.
- If your app disables Electron's `runAsNode` fuse, Electron ignores `ELECTRON_RUN_AS_NODE`. In
  that case, or if a packaged asar path cannot be read by the daemon, pass explicit absolute paths
  to a real Node 20+ runtime and an **unpacked** `helper/daemon.js` with its runtime
  `node_modules` as the second argument:

```js
async function enablePackagedAppHelper (senderKey, absolutePngPath) {
  await helper.enable(
    { key: senderKey, appId: 'my-app', appName: 'My App', icon: absolutePngPath },
    {
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      daemonPath: 'C:\\Program Files\\My App\\helper-runtime\\node_modules\\hypernotification\\helper\\daemon.js'
    }
  )
}
```

Those absolute paths are also what login startup uses, so reinstall on app update/move and verify
the full flow on your target OS before shipping. The Electron runtime flow is covered only by
fake-runner tests on this host; it has not been tested on a real Electron app.

## Security and limitations

- Notifications are stored as **plaintext** blocks in the Hypercore. Anyone with the public key
  can read and replicate them; payload encryption is not included.
- Only the holder of the sender's writable storage/secret can append. Receivers open the core
  read-only and can only upload blocks already signed by the sender. Hyperswarm connections are
  encrypted and discovery uses the core's discovery key.
- No central server, accounts, sender identity/edit/delete/expiry, read receipts, delivery
  acknowledgements, or receiver-to-receiver messaging. Read state stays local; the sender is not
  told what was read.
- Read state is per receiver device, not synced across devices.
- The public DHT exposes normal Hyperswarm metadata/IP participation; use the `dht` option for
  private/test networks.
- `time` comes from the sender's clock and is informational; block index defines order.
- Catch-up is unavailable while the sender and every peer with the missing blocks are offline.
- The background helper has its own storage and delivery ledger. It does not share storage, IPC,
  or read state with the app, so both may receive the same notification independently. Startup
  registration is only installed when you explicitly call `helper.enable`/`helper.install`
  (Node helper API, `hypernotification-helper` CLI, or `node helper/cli.js install`); `npm
  install` and importing the module never enable it or change startup settings. Windows popup is
  tested on real Windows and working; Windows login startup is tested on real Windows and passed
  (after signing back in, the popup appeared without running `install` again). Two apps with
  custom registry identity were tested on real Windows by the user and worked. Linux popup on
  WSL2 failed (notification service did not start); Linux desktop popup and login startup have
  not been tested on a real Linux desktop. Packaged Electron apps are untested, and the
  `ELECTRON_RUN_AS_NODE` daemon startup flow is covered by fake-runner tests only. The macOS
  adapter is implemented with fake-runner tests only and has not been tested on a real Mac.
  Mobile blind-push support is not included yet.

## Tests

Tests use `brittle` with isolated temporary storage and a local loopback HyperDHT testnet; they
do not depend on the public network.

```sh
npm test
```
