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
- Separate background desktop helper under `helper/` with its own storage, Linux and native
  Windows adapters, and platform selection by OS (macOS adapter planned)
- Terminal examples and an Electron desktop-popup example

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
is selected automatically from the OS: Linux (`systemd --user` + `notify-send`) or native Windows
(`HKCU` Run startup + WinRT toast via built-in Windows PowerShell 5.1). The macOS adapter is
planned (M10b, not implemented yet).

> Important: this repository's development did not install the helper on your machine, did not
> open real popups, and did not change any startup settings. Only run `install` if you approve
> installing the per-user login startup entry and starting the helper immediately.

#### Service commands (same on Linux and Windows)

```sh
node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>]
node helper/cli.js stop
node helper/cli.js status
node helper/cli.js uninstall [--purge]
```

- `install` requires a 64-character sender key. `--types` takes a comma-separated list; omit it
  to receive all types. `--app-storage` optionally guards against overlapping app/helper storage.
- `install` validates the key/types/config and storage separation **before writing any file or
  changing startup**. Equal, nested, or reverse-nested helper/app storage is rejected with
  `HELPER_STORAGE_CONFLICT`.
- `stop` stops the running helper without deleting config, startup registration, or storage.
  `status` reports `active`, `inactive`, or `not-installed` and shows a shortened key summary and
  paths, never the full key. `uninstall` removes startup registration and config; receiver storage
  is preserved unless you pass `--purge`.
- Config files are written with mode `0600` on POSIX and restrictive per-user permissions on
  Windows (best effort). `HYPERNOTIFICATION_HELPER_HOME` overrides path resolution for isolated
  tests.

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
  XML, invoked from built-in Windows PowerShell 5.1 (`powershell.exe`) without a shell. It uses
  the built-in Windows PowerShell AppUserModelID
  `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe` and does **not**
  create any shortcut. Notification title/body are passed through environment variables, not
  interpolated into command arguments, and inserted as XML text nodes so quotes, `<`, `&`,
  Unicode, and newlines are safe. Title/body fallback matches Linux behavior. Popups display as
  **"Windows PowerShell"**; a custom app name and icon is future work.
- **Logging:** the Windows notifier logs its Setting (PowerShell command, AppUserModelID, script
  path) and captures PowerShell stderr/failures. The PowerShell script writes errors to stderr
  and exits non-zero; failures are reported as `NOTIFY_FAILED`, logged, and do not stop the
  daemon. The legacy WinForms `NotifyIcon.ShowBalloonTip` path and a custom shortcut/AUMID toast
  both ran without error but showed no popup in real-Windows tests, so they were replaced by the
  built-in PowerShell AppUserModelID toast method.
- **Login startup:** per-user `HKCU\...\Run` value containing the quoted absolute `node`,
  `helper/daemon.js`, and config paths. Windows documents a 260-character command-line limit for
  this value; `install` fails with `STARTUP_COMMAND_TOO_LONG` instead of writing an overlong
  entry. `install` also starts the daemon immediately in a detached, hidden process and records
  its PID. Reinstall stops the old PID, updates config/startup, and starts a new daemon. `stop`
  uses `taskkill.exe /PID <pid> /T /F` and removes the PID file; `uninstall` also deletes the
  `Run` value and config.
- **Verification status:** Windows popup is tested on real Windows and working. Windows login
  startup is not tested yet. The Windows adapter is covered by fake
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
# (it is shown as "Windows PowerShell").
# Check the per-user Run entry (read-only):
Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'HypernotificationHelper'

# Windows login startup is not tested yet; to verify it later: sign out and back in, then send
# another message.

# Optional: stop without removing login startup/config/storage
node helper/cli.js stop

# Remove startup entry and config (no shortcut was created); receiver storage is kept unless
# --purge is added
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge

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

#### Tested vs. not tested (as of M10a)

| OS | Automated tests on this Linux host | CI on native OS | Real desktop popup | Real login startup install/verify |
| --- | --- | --- | --- | --- |
| Linux | Passed (local testnet + fake `notify-send`/`systemctl`) | Not added yet (M10c) | **Failed on WSL2** (notification service did not start); **not tested on a real Linux desktop** | Not tested |
| Windows (native) | Fake adapter tests passed on Linux host | Not added yet (M10c) | **Tested on real Windows; working** | **Not tested yet** |
| macOS | Not implemented yet (M10b) | Not added yet (M10c) | **Not implemented yet** | **Not implemented yet** |

Windows popup is tested on real Windows and working. Windows login startup is not tested yet.
Linux popup on WSL2 failed (notification service did not start) and has not been tested on a real
Linux desktop. macOS is not implemented yet. Do not treat fake tests on this Linux host as proof
of any untested OS flow.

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
  registration is only installed when you explicitly run `node helper/cli.js install`; this work
  did not enable it or change startup settings. Windows popup is tested on real Windows and
  working; Windows login startup is not tested yet. Linux popup on WSL2 failed (notification
  service did not start) and has not been tested on a real Linux desktop. macOS is not
  implemented yet. Mobile blind-push support is not included yet.

## Tests

Tests use `brittle` with isolated temporary storage and a local loopback HyperDHT testnet; they
do not depend on the public network.

```sh
npm test
```
