# hypernotification — Plan (built 0.1.0)

Status: **implemented locally, awaiting review**. Version remains **0.1.0**; not published.
All milestones M1–M8 are complete and the full Brittle suite passes (32/32 tests, 387/387
asserts) against the local loopback HyperDHT testnet.

Target initial version: **0.1.0**. The version will not be bumped or published without approval.

Revision notes: CommonJS only; richer v1 notification format (`type`, `title`, `body`, `data`,
`priority`, package-added `id` and `time`); receiver type filters; local delivery ledger, local read
state, and read APIs; Electron desktop-popup example; explicit catch-up availability requirement.
The earlier title/body-only draft format is discarded and is **not** a supported v1 shape.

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

### Non-goals (for 0.1.0)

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
- No global package installs and no system-setting changes.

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
│   └── shutdown.test.js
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
- Tests run with Brittle on Node. A CommonJS-load test runs in the suite. If a `bare` runtime
  binary is already available, an optional Bare smoke test of require/ready/close is run; no
  global installation will be performed. The Electron example is checked through a worker/import
  smoke path and documented manual template run; Electron itself is not installed globally.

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

Test rules during implementation: write the test first for each milestone, watch it fail, add
code, run **all** tests after each milestone, and never delete or weaken a test to make it pass.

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

## 9. Versioning and documentation rules

- Start at `0.1.0`; while below `1.0.0`, breaking changes bump minor, new features bump minor,
  fixes bump patch.
- Every feature update also updates `plan.md`, tests, code, and `CHANGELOG.md`.
- Stored v1 notifications (full shape above) remain readable; compatibility is covered by tests
  and fixtures. The unreleased title/body-only draft shape is not a valid v1 format.
- README must state: catch-up requires the sender, or a peer that already has a copy of the
  missing blocks, to be online.
- Never bump the version or run `npm publish` without explicit user approval.
