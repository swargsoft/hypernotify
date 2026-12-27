# About `hypernotification`

`hypernotification` is a small **CommonJS Node.js / Bare package** for sending
peer-to-peer notifications using **Hyperswarm**, **Corestore**, and **Hypercore**.

Instead of sending notifications through a central server or cloud push service, a sender owns
one append-only Hypercore log and shares its public key. Receivers subscribe to that key,
discover each other through the distributed hash table (DHT), replicate the log, and receive
each notification as one signed block.

Current package version: **0.1.0** (built locally; not published to npm yet).

---

## 1. What problem does it solve?

Normally, notifications require a backend server:

```text
Sender app  ->  Your server / push service  ->  Receiver app
```

`hypernotification` removes the central application server:

```text
Sender  <-->  Hyperswarm peer discovery + Hypercore replication  <-->  Receiver(s)
```

A sender only needs to publish its public key. Receivers use that key to find peers and download
notifications directly from the sender or from another receiver that already has a copy.

It supports:

- live notifications while both sides are online,
- offline catch-up when the receiver starts later,
- catch-up from another peer that has a copy of the history while the sender is offline,
- multiple receivers,
- receiver-side type filters,
- local read/unread state,
- a versioned notification format,
- validation of all incoming blocks.

---

## 2. Technology used and why

### Hyperswarm

Used for:

- finding peers on a topic,
- encrypted peer-to-peer connections,
- allowing receivers to reconnect and catch up.

The topic is the Hypercore's **discovery key** (`core.discoveryKey`), not the read key. The
discovery key lets peers find the same log without exposing additional information.

Sender joins as a server:

```js
{ server: true, client: false }
```

Receivers join as both server and client:

```js
{ server: true, client: true }
```

That second part is important: receivers can serve blocks they already downloaded to other
receivers, so a new receiver can catch up from an old receiver even if the original sender is
currently offline.

### HyperDHT

HyperDHT is the DHT powering Hyperswarm. By default, the example and package use the public DHT
bootstrap network. Tests use a local loopback HyperDHT bootstrapper so tests do not depend on
the public internet.

The constructor accepts an advanced `dht` option to pass a custom HyperDHT-compatible node. The
package owns and closes that node on `close()`.

### Corestore

Corestore manages multiple local Hypercores in one storage directory. In this package it stores:

- the sender's writable notification core,
- a receiver's read-only remote notification core,
- each receiver's local delivery ledger/cursor core,
- each receiver's local read-state core.

Corestore also replicates all relevant cores over a Hyperswarm connection using:

```js
store.replicate(connection)
```

### Hypercore

Hypercore is a signed, append-only log:

- every notification is one block,
- blocks are ordered by block index,
- only the holder of the sender's writable storage/secret can append,
- receivers open the core read-only by public key,
- Hypercore verifies block signatures and log integrity during replication.

Ordering comes from the block index, not from timestamps. The notification `id` includes the
block index, so IDs are stable and unique per sender core.

### CommonJS + cross-runtime dependencies

The package is CommonJS, like Hypercore itself:

```js
const Hypernotification = require('hypernotification')
```

Runtime source files use `require()` / `module.exports` and no Node-only `node:*` imports. It is
designed to run in:

- Node.js 20+,
- Bare,
- the Bare worker inside a `hello-pear-electron` app.

Cross-runtime helper packages:

- `bare-events` — EventEmitter API on Node and Bare,
- `b4a` — buffer/byte helpers on Node and Bare.

### Brittle + local HyperDHT

- `brittle` is the test runner.
- `hyperdht` is a development dependency used to create a local loopback DHT network for tests.

Tests use temporary directories and clean them up afterward. No test depends on the public DHT.

### Electron (example only)

The Electron desktop-popup example follows the `hello-pear-electron` architecture:

```text
renderer/app.js
    <-> window.bridge (preload.js)
    <-> electron/main.js
    <-> FramedStream(Bare.IPC)
    <-> workers/main.js (Bare, CommonJS)
```

Electron's main process uses Electron's `Notification` API to show a desktop popup when the
worker reports a notification. Electron/Pear dependencies are not runtime dependencies of this
package; the example shows how to integrate it into an existing `hello-pear-electron` app.

---

## 3. How it works

### Sender

1. Opens/creates a named writable Corestore core.
2. Exposes its public key as `instance.key` (64-character lowercase hex).
3. `listen()` joins the core's discovery key on Hyperswarm as a server.
4. `send(input)`:
   - validates the input,
   - fills defaults for `body`, `data`, and `priority`,
   - generates `id` and `time`,
   - encodes the complete v1 JSON block,
   - appends it to the Hypercore.
5. Sender concurrent sends are serialized in call order.

### Receiver

1. Opens the remote notification core read-only using the supplied public key.
2. Opens/loads local delivery ledger and local read-state ledger.
3. `listen()` joins the discovery key as both server and client.
4. Consumes source blocks sequentially from index `0` upward:
   - fetches one block at a time,
   - validates the full v1 format and exact ID/block-index match,
   - checks the receiver's `types` filter,
   - records the block in the delivery ledger,
   - emits `'notification'` if valid and selected,
   - emits `'warning'` and skips invalid/unsupported/oversized blocks.
5. Already delivered blocks are not emitted again after a clean restart.
6. A receiver periodically refreshes discovery while listening, so a restarted sender can be
   found again.

### Delivery cursor vs read state

These are intentionally separate:

**Delivery ledger/cursor**

- Stored in a local Corestore core.
- One record per processed source block.
- Record contains the source block index and either:
  - the delivered notification ID, or
  - `null` if filtered out or skipped.
- Determines whether a notification has been delivered.
- Prevents replay after a clean restart.
- Filtered or skipped blocks still advance the cursor so one block cannot wedge the stream.

**Read state**

- Stored in a separate local Corestore core.
- Contains IDs explicitly marked by `markAsRead(id)`.
- Delivery does **not** mark a notification as read.
- Every delivered notification starts unread.
- `unreadCount()` and `list().read` combine delivery records with local read state.
- Read state is local to one receiver device and is never sent to the sender.

### Offline catch-up

When a receiver starts later or reconnects, it sees the sender/peer's newer core length and
drains all blocks after its local delivery cursor.

**Important limitation:** catch-up requires the sender, or another peer that already has a copy
of the missing blocks, to be online. If every copy holder is offline, the missing blocks are
unavailable until one of them comes back online.

---

## 4. What it can do

- Live peer-to-peer notifications.
- Offline backlog catch-up while the sender or a copy-holding peer is online.
- Multiple simultaneous receivers.
- Late-joining receivers catching up history.
- Receiver-created notifications with:
  - `type`,
  - `title`,
  - optional `body`,
  - small JSON `data`,
  - `priority` (`low`, `normal`, `high`).
- Package-generated `id` and UTC `time`.
- Receiver type filtering.
- Mark notifications read locally.
- Count unread notifications.
- List stored delivered notifications newest-first with optional type/limit filters.
- Warning events for malformed/unsupported remote blocks.
- Stable error codes.
- Clean idempotent shutdown.
- Persistent sender key/history and receiver delivery/read state.
- Node.js, Bare, and `hello-pear-electron` Bare-worker usage.

## 5. What it does not do (0.1.0 limitations)

- No central server, account system, or package-hosted signaling service.
- No payload encryption. Anyone with the public key can read/replicate the notification blocks.
- No sender identity/display names.
- No editing, deleting, or expiring notifications.
- No read receipts or delivery acknowledgements to the sender.
- No receiver-to-receiver application messaging.
- No multi-writer cores; one sender owns the writable core.
- No `markAsUnread`, archive, delete, mute, or per-notification ignore API.
- No CLI binary or packaged Electron app; examples are provided.
- No ESM package entry.
- No guaranteed catch-up when every copy holder is offline.
- No exactly-once guarantee across an abrupt crash between emitting a notification and saving its
  delivery record. Clean close/restart is duplicate-free; a crash in that narrow window can
  replay one notification. Read records are idempotent by ID.
- Read state is not synced between devices.

---

## 6. Where you can use it

Useful for situations where peers need direct notifications without operating a backend:

- Build/test/deploy completion alerts between machines.
- Team or lab status notifications.
- Peer-to-peer desktop popups in an Electron/Pear app.
- Local network or distributed tooling alerts.
- Notifications between devices belonging to the same user.
- Offline-tolerant message/alert histories where an online sender or peer can serve history.
- Learning/demonstrating Hyperswarm + Corestore + Hypercore application patterns.

It is not a good fit for:

- secret/confidential payloads without adding your own encryption,
- guaranteed delivery while all peers are offline,
- public anonymous broadcasting without sharing a subscription key,
- scenarios requiring a central audit log or sender identity,
- high-volume spam-resistant public feeds (only the sender key holder can write, but payload
  size is intentionally small).

---

## 7. Installation and loading

From another project (once published or linked locally):

```sh
npm install hypernotification
```

CommonJS loading:

```js
const Hypernotification = require('hypernotification')
```

Package metadata:

- `package.json` version `0.1.0`,
- `"type": "commonjs"` (no ESM module type),
- `"main": "index.js"`,
- `"exports"` maps `.` for `require`, `bare`, `node`, and `default` to `./index.js`.

Inside this repository, examples use `require('..')` to load the local package.

---

## 8. Quick test with two terminals

From the repository root:

```sh
cd "/mnt/c/Users/Satyam Prajapati/Desktop/peer-lab/hypernotification"
rm -rf hypernotification-data
```

### Terminal 1 — sender

```sh
node examples/sender.js
```

It prints a new key:

```text
Sender key: <64-character-key>
Share this key with receivers, then type a message and press Enter.
```

Copy that key. Leave Terminal 1 running.

### Terminal 2 — receiver

```sh
node examples/receiver.js <PASTE_KEY_HERE>
```

You should see:

```text
Listening for sender key: <key>
```

Do **not** put words such as `hello` after the key unless you intentionally want them to be
notification type filters. `examples/sender.js` sends notifications with type `message`.

Then go to Terminal 1 and type:

```text
hii
```

Press Enter. Terminal 1 prints `sent <key>:0`, and Terminal 2 prints the notification.

### Test offline catch-up

1. Keep Terminal 1 running.
2. Press `Ctrl+C` in Terminal 2.
3. Type another message in Terminal 1, e.g. `missed message`.
4. Restart Terminal 2 with the same key:

   ```sh
   node examples/receiver.js <SAME_KEY>
   ```

The missed message should appear. Previously delivered notifications should not be repeated.

### Optional type-filter test

Send only type `message`:

```sh
node examples/receiver.js <SAME_KEY> message
```

Or use a custom programmatic sender with type `build.finished`:

```sh
node examples/receiver.js <SAME_KEY> build.finished
```

**Caveat:** changing the receiver filter does not retroactively deliver previously filtered
blocks in the same receiver storage. Use fresh receiver storage to replay history under a new
filter.

### Reset example data

```sh
rm -rf hypernotification-data
```

The default storage folders are:

- `./hypernotification-data/sender/`
- `./hypernotification-data/receiver/<key-prefix>/`

Set `HYPERNOTIFICATION_STORAGE=/some/dir` to override for the terminal examples.

---

## 9. Programmatic usage

### Sender example

```js
const Hypernotification = require('hypernotification')

async function main () {
  const sender = new Hypernotification('./data/sender')

  await sender.ready()
  await sender.listen()
  console.log('sender key:', sender.key)

  const notification = await sender.send({
    type: 'build.finished',
    title: 'Build finished',
    body: 'All checks passed.',
    data: { branch: 'main', attempt: 2 },
    priority: 'high'
  })

  console.log('sent:', notification.id, notification.time)

  // Keep running while receivers need catch-up.
  // await sender.close()
}

main().catch(console.error)
```

### Receiver example

```js
const Hypernotification = require('hypernotification')

async function main () {
  const receiver = new Hypernotification('./data/receiver', {
    key: process.argv[2],
    types: ['build.finished', 'message'] // omit = all; [] = none
  })

  receiver.on('notification', async (notification) => {
    console.log(notification)
    // Delivered is unread by default:
    // await receiver.markAsRead(notification.id)
  })

  receiver.on('warning', (warning) => {
    console.warn('skipped block:', warning)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('unread:', await receiver.unreadCount())
  console.log('recent:', await receiver.list({ limit: 10 }))
}

main().catch(console.error)
```

---

## 10. API summary

### Constructor

```js
const instance = new Hypernotification(storage, options?)
```

- `storage`: required non-empty directory path string or Corestore-compatible storage object.
- `options.key`: receiver subscription key (64-char hex or 32-byte `Uint8Array`/`Buffer`).
  Omit to be a sender.
- `options.types`: receiver-only array of up to 128 type strings. Duplicates removed. Omit to
  receive all; `[]` receives none.
- `options.dht`: advanced custom HyperDHT-compatible node. Owned/closed by the instance.

### Properties

- `key`: `null` before `ready()`, then lowercase 64-char hex sender public key.

### Methods

| Method | Role | Purpose |
| --- | --- | --- |
| `await ready()` | both | Open storage/core/state and load local state |
| `await listen()` | both | Join Hyperswarm and start replication/catch-up |
| `await send(input)` | sender | Validate and append a notification |
| `await markAsRead(id)` | receiver | Persist local read status for a delivered notification |
| `await unreadCount()` | receiver | Count delivered selected notifications not marked read |
| `await list({ type?, limit? })` | receiver | Return delivered notifications newest-first with `read` flags |
| `await close()` | both | Idempotent cleanup and shutdown |

### Events

- `'notification'` → `{ id, time, type, title, body, data, priority }`
- `'warning'` → `{ code, message, index }` for skipped invalid, unsupported, or oversized remote
  blocks. Filtered valid blocks are silently skipped and do not emit a warning.

Event methods come from `bare-events` (`.on`, `.once`, `.off`, etc.).

### `send(input)` fields

| Field | Required | Rules |
| --- | --- | --- |
| `type` | yes | 1–64 UTF-8 bytes, trimmed, no ASCII control chars |
| `title` | yes | 1–256 UTF-8 bytes, no ASCII control chars |
| `body` | no | 0–4096 UTF-8 bytes, default `''`, newlines allowed |
| `data` | no | small plain JSON object, default `{}` |
| `priority` | no | `low`, `normal`, `high`; default `normal` |

Caller-supplied `id`, `time`, unknown fields, arrays, wrong types, or invalid values reject with
`INVALID_NOTIFICATION` and append nothing.

### `list(options)`

- Returns newest-first delivered notifications:
  `{ id, time, type, title, body, data, priority, read }`.
- `type`: optional exact type filter.
- `limit`: integer `1`–`500`; default `50`.
- Returns fresh copies.
- Filters and limits reject with `INVALID_LIST_OPTIONS`.

### `markAsRead(id)`

- ID must belong to this core.
- Notification must have been delivered already.
- Idempotent.
- Works inside the `'notification'` handler.
- Does not move delivery cursor or send anything to sender.

---

## 11. Data format v1

Every notification is stored as one compact UTF-8 JSON Hypercore block with exact keys:

```json
{
  "v": 1,
  "id": "<64-char-sender-key>:<block-index>",
  "time": "2026-12-26T12:34:56.789Z",
  "type": "build.finished",
  "title": "Build finished",
  "body": "All checks passed.",
  "data": { "branch": "main" },
  "priority": "high"
}
```

Stored block is canonical field order without whitespace:

```json
{"v":1,"id":"...","time":"...","type":"...","title":"...","body":"...","data":{},"priority":"normal"}
```

Rules and limits:

- `v` must be integer `1`.
- `id`: package-generated `<core-key-hex>:<index>`; max 81 bytes; canonical decimal index.
- `time`: `YYYY-MM-DDTHH:mm:ss.sssZ`; real calendar UTC timestamp; sender wall clock only.
- `type`: 1–64 UTF-8 bytes; no control characters; no leading/trailing whitespace.
- `title`: 1–256 UTF-8 bytes; no control characters.
- `body`: 0–4096 UTF-8 bytes.
- `data`: plain JSON object; compact UTF-8 serialization ≤ 2048 bytes; nesting depth ≤ 8;
  only strings, finite numbers, booleans, `null`, arrays, plain objects; no cycles,
  `undefined`, functions, symbols, BigInt, NaN/Infinity, sparse arrays, or non-plain objects;
  keys `__proto__`, `constructor`, `prototype` are rejected at every depth.
- `priority`: `low`, `normal`, or `high`.
- Whole encoded block: **≤ 16384 bytes (16 KiB)** including JSON escaping.
- The old unreleased title/body-only draft shape is invalid and skipped by receivers.
- Stored v1 fixtures are kept in tests to guard future readability.

---

## 12. Type filters

Receiver option:

```js
new Hypernotification(storage, { key, types: ['build.finished', 'chat'] })
```

Behavior:

- omitted → receive all types,
- `[]` → receive none,
- duplicates removed,
- max 128 entries,
- each entry must be a valid type string.

Filtered valid blocks:

- do not emit `'notification'`,
- do not count in `unreadCount()`,
- do not appear in `list()`,
- cannot be marked read,
- still advance the delivery cursor and are recorded as `null` in the delivery ledger.

Therefore, reusing the same receiver storage with a wider filter later does not retroactively
deliver previously filtered blocks. Create fresh receiver storage to replay history under a new
filter.

---

## 13. Error codes

Errors have a stable `.code`:

| Code | Meaning |
| --- | --- |
| `INVALID_STORAGE` | missing/invalid storage or options |
| `INVALID_KEY` | key not 64 hex chars or 32 bytes |
| `INVALID_TYPES` | bad type filter, or `types` on sender |
| `INVALID_NOTIFICATION` | invalid `send()` input or oversized encoded notification |
| `INVALID_LIST_OPTIONS` | invalid `list()` options/type/limit |
| `INVALID_ID` | malformed ID or wrong core prefix |
| `NOTIFICATION_NOT_FOUND` | ID not delivered to this receiver |
| `INVALID_CURSOR` | corrupted local delivery ledger |
| `INVALID_READ_STATE` | corrupted local read-state ledger |
| `NOT_READY` | called before `ready()` resolved |
| `NOT_WRITABLE` | `send()` on receiver |
| `NOT_RECEIVER` | read/list APIs on sender |
| `CLOSED` | instance closed |

Remote malformed blocks are reported via `'warning'`, not via thrown errors or
`'notification'`.

---

## 14. Project files

```text
.
├── index.js                      # CommonJS entry: module.exports = Hypernotification
├── package.json
├── package-lock.json
├── src/
│   ├── hypernotification.js      # lifecycle, swarm, replication, delivery/read APIs
│   ├── format.js                 # v1 encode/decode, validation, limits
│   ├── state.js                  # local delivery/read record validation
│   ├── constants.js              # limits, names, version
│   └── errors.js                 # error class/helper
├── test/
│   ├── helpers/
│   │   ├── testnet.js            # local loopback HyperDHT test network
│   │   └── temp.js               # temp directory helpers
│   ├── fixtures/
│   │   └── v1-blocks.json        # stored v1 compatibility fixtures
│   ├── format.test.js
│   ├── validation.test.js
│   ├── send-receive.test.js
│   ├── type-filter.test.js
│   ├── offline-catchup.test.js
│   ├── restart.test.js
│   ├── several-receivers.test.js
│   ├── read-state.test.js
│   ├── malformed-remote.test.js
│   ├── shutdown.test.js
│   └── module.test.js
├── examples/
│   ├── sender.js                 # terminal sender
│   ├── receiver.js               # terminal receiver <key> [types...]
│   └── electron/
│       ├── README.md
│       ├── workers/main.js       # Bare CommonJS worker
│       ├── electron/main.js      # Electron main + desktop Notification popup
│       ├── electron/preload.js   # window.bridge
│       ├── renderer/index.html
│       └── renderer/app.js
├── README.md
├── CHANGELOG.md
├── plan.md
└── about.md
```

Runtime package files exclude tests and `plan.md`; tests and helper files are development-only.

---

## 15. Electron desktop-popup example

The example is under `examples/electron/`. It is meant to be copied into a
`hello-pear-electron` clone:

1. Clone/install `hello-pear-electron`.
2. Add `hypernotification` to its dependencies.
3. Copy the example worker/main/preload/renderer files into the template.
4. Set the template `upgrade` link with `pear touch`.
5. Run `npm start`.

When the Bare worker receives a notification, it sends a JSON message through
`FramedStream(Bare.IPC)` to the Electron main process. The main process shows an Electron
`Notification` popup and forwards the message to the renderer, which displays the inbox,
unread count, list, and mark-as-read buttons.

---

## 16. Tests and verification

Run all Node tests with a local testnet:

```sh
npm test
```

Current verification status:

- 32 tests / 387 assertions passing on Node,
- 11/11 format tests passing in embedded Bare runtime,
- Bare `require` + `ready()` + `close()` smoke test passing,
- terminal sender/receiver two-process smoke test passing,
- package dry-run includes runtime files, examples, and docs only.

Test coverage includes:

- v1 encoding/decoding and compatibility fixtures,
- strict validation and size/JSON/data limits,
- CommonJS packaging/loading,
- live send/receive,
- type filters and restart behavior,
- offline catch-up,
- sender/receiver restart with no replay,
- close inside notification handler,
- multiple receivers and peer-copy catch-up,
- read/unread state, list filtering/limit/fresh copies,
- corrupted local state rejection,
- malformed/unsupported/oversized remote blocks,
- idempotent shutdown and lifecycle behavior.

---

## 17. Troubleshooting

### Receiver shows `Selected types: ...` but no notifications

Everything after the key in `examples/receiver.js` is a **type filter**, not message text.

- To receive all: `node examples/receiver.js <key>`
- To receive sender example notifications: `node examples/receiver.js <key> message`

`examples/sender.js` sends notifications with type `message`.

### Receiver was previously run with a wrong filter

Filtered blocks were recorded and skipped permanently for that receiver storage. To replay old
history, remove receiver example data and restart:

```sh
rm -rf hypernotification-data/receiver
node examples/receiver.js <key>
```

### Nothing appears after starting both

- Confirm both are run from this project folder.
- Confirm the receiver key exactly matches the sender's new key.
- Keep the sender terminal running and type a line in it.
- Wait a few seconds for public DHT discovery.
- Check that the receiver command has no accidental extra type-filter words.

### Catch-up does not work

At least one of these must be online:

- the sender, or
- another peer that already has the missing blocks.

Receivers join as server + client so they can share downloaded history, but if every copy holder
is offline, missing blocks cannot be downloaded.

### Storage confusion after tests

Use a fresh directory or delete `hypernotification-data/` to start clean. Do not run two
instances against the same storage directory at the same time.

---

## 18. Security and operational notes

- Notifications are plaintext blocks in the Hypercore. Do not put secrets in them unless you add
  application-level encryption.
- Only the sender storage/secret holder can append to the core.
- Receivers can only serve signature-verified blocks they already have.
- Receiver delivery/read state cores are local device state and are not notification content.
- The public DHT exposes normal Hyperswarm network metadata; use the `dht` option for private or
  test networks.
- `time` is informational sender wall-clock metadata; block index is authority for ordering.
- Treat malformed remote blocks as untrusted input: the package validates shape, sizes, IDs,
  timestamps, and JSON data, emits warnings, and skips bad blocks.
- Never publish or bump the package version without explicit approval (current version remains
  `0.1.0`).
