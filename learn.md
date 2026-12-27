# Learn how `hypernotification` was built

This file is a guided tour of the package: why each piece exists, how the code works, how the
parts fit together, and how you can add features yourself.

Current version: **0.1.0** (local implementation, not published). All runtime code is CommonJS in
`index.js` and `src/`.

---

## 1. The mental model

`hypernotification` is a small peer-to-peer notification system built on three pieces:

| Piece | Role in this package |
| --- | --- |
| **Hypercore** | One signed, append-only log. Each notification is one JSON block. |
| **Corestore** | Manages the local cores: sender log, receiver remote log, delivery ledger, read ledger. |
| **Hyperswarm** | Finds peers interested in the same core and exchanges encrypted connections. |

A sender owns one writable Hypercore. Its public key identifies the feed:

```text
sender core public key (64 hex chars)
  = identity of the notification feed
  = the key you give to receivers
```

A receiver opens that core read-only by key. When peers connect, Corestore replicates the core
over the connection. The receiver walks blocks sequentially from index `0`, validates them, and
emits notifications.

```text
SENDER                                    RECEIVER
──────                                    ────────
Notification object
        │
        ▼
format.encodeNotification()               Hypercore blocks replicated
  validates input                               │
  adds id + time                                ▼
  adds v: 1                               format.decodeBlock()
  appends to sender Hypercore                validates shape, id, limits
        │                                       │
        ▼                                       ├── valid + selected type
Hyperswarm replication  ───────────────────►    │     └─► emit 'notification'
  (sender core discovery key)                   │
                                                ├── filtered valid type
                                                │     └─► record null, no event
                                                │
                                                └── invalid / unsupported
                                                      └─► emit 'warning'
                                                            record null
                                                │
                                                ▼
                                       persist delivery record
                                       (local cursor core)
```

Separate from the delivery cursor, a receiver has a **read-state core** for `markAsRead()`.

---

## 2. Why these technologies

- **Hyperswarm** — peer discovery and encrypted connections without running a server.
  Both sides join the core's `discoveryKey` (not the public key itself).
- **Corestore** — stores multiple cores under one local storage directory and replicates all of
  them over each connection with `store.replicate(connection)`.
- **Hypercore** — provides append-only ordering, signatures, and block retrieval. Ordering is
  by block index; `time` is only informational sender-clock metadata.
- **`bare-events`** — a cross-runtime EventEmitter that works in Node.js and Bare.
- **`b4a`** — cross-runtime buffer/byte helpers (`b4a.byteLength`, `b4a.from`, etc.).
- **CommonJS** — matches the Hypercore ecosystem and works in Node.js, Bare, and the
  `hello-pear-electron` Bare worker without ESM runtime complications.
- **`brittle` + local `hyperdht`** — deterministic tests without using the public network.
- **Electron example only** — desktop popup integration lives in `examples/electron/`; Electron,
  Pear and FramedStream are not runtime dependencies of this package.

Runtime files deliberately avoid `node:*` imports. That is why the package can load in Bare as
well as Node. Tests and examples may use Node-specific modules.

---

## 3. File-by-file map

### `index.js`

```js
const Hypernotification = require('./src/hypernotification')
module.exports = Hypernotification
```

The public entry point exports the class. `package.json` maps every export condition
(`require`, `bare`, `node`, `default`) to `./index.js` and declares `"type": "commonjs"`.

### `src/constants.js`

One frozen source of truth for:

- format version (`1`),
- core names/prefixes,
- byte limits (block, type, title, body, data),
- data depth, type count, list limit defaults/max,
- priority values and default.

Why: validators, encoders, state decoders and tests all need the same limits. Changing a limit
here updates behavior everywhere (but tests and docs must be updated too).

### `src/errors.js`

Defines `HypernotificationError` with a stable `.code` and optional `.cause`, plus
`createError(code, message, cause)`.

Why: callers can branch on `err.code` instead of parsing messages. Examples:
`INVALID_NOTIFICATION`, `NOT_READY`, `CLOSED`, `INVALID_CURSOR`.

### `src/format.js`

Handles everything about the **notification wire/storage format**:

- plain-object and byte-length helpers,
- key and ID helpers,
- field validators,
- `normalizeSendInput(input)`,
- `encodeNotification(input, { keyHex, index, now })`,
- `decodeBlock(raw, { keyHex, index })`.

It throws fine-grained internal codes (`INVALID_TYPE`, `INVALID_TITLE`, `INVALID_DATA`,
`ID_MISMATCH`, `UNSUPPORTED_VERSION`, ...). Those fine-grained codes become `warning.code` for
malformed remote blocks. For local `send()`, `normalizeSendInput()` catches them and wraps the
failure into one public code: `INVALID_NOTIFICATION`.

Why the same validators are used on both sides:

- sender fails fast and appends nothing on bad input,
- receiver treats remote blocks as untrusted and reports exactly why a block was skipped,
- both sides enforce identical rules, so a sender cannot accidentally emit something receivers
  will reject (unless the sender binary is modified/malicious).

### `src/state.js`

Defines the two **local receiver state** record formats:

1. **Delivery record** — `{ v: 1, index, id }`
   - `index` must equal the position in the delivery core (sequential records),
   - `id` is either a valid notification ID **exactly matching** that source block index, or
     `null` for filtered/skipped blocks.
2. **Read record** — `{ v: 1, id }`
   - records one delivered ID marked as read.

Both decoders require exact fields, exact version, valid shape, and reject corruption. This is
why corrupted local state fails closed with `INVALID_CURSOR` or `INVALID_READ_STATE` instead of
silently replaying or skipping history.

### `src/hypernotification.js`

The orchestrator. It owns:

- lifecycle (`ready`, `listen`, `close`),
- Corestore and cores,
- Hyperswarm discovery and replication,
- sender queue and receiver drain loop,
- delivery ledger and read-state ledgers in memory and on disk,
- public receiver read APIs (`markAsRead`, `unreadCount`, `list`),
- event emission (`'notification'`, `'warning'`).

Read this file in the order of the section below.

### Tests (`test/`)

- `format.test.js` — v1 encode/decode, defaults, fixtures, limits, errors.
- `module.test.js` — CommonJS packaging and no ESM/`node:` in runtime files.
- `validation.test.js` — `send()` validation and serialization.
- `send-receive.test.js` — live delivery.
- `type-filter.test.js` — receiver type filters.
- `offline-catchup.test.js` — backlog catch-up.
- `restart.test.js` — clean restart, cursor persistence, handler close.
- `several-receivers.test.js` — multiple receivers and peer-copy catch-up.
- `read-state.test.js` — unread/list/markAsRead, persistence, corruption.
- `malformed-remote.test.js` — invalid remote blocks become warnings and are skipped.
- `shutdown.test.js` — idempotence, lifecycle and close during pending operations.

`test/helpers/testnet.js` creates a loopback HyperDHT bootstrapper on a free UDP port and gives
each instance its own ephemeral DHT node. `test/helpers/temp.js` creates/removes temporary
storage directories.

---

## 4. Constructor and lifecycle

### Constructor

`new Hypernotification(storage, options?)` only sets fields and prepares flags; it does not open
anything. Options are checked for validity later in `ready()` (except non-object `options`,
which is stored as an option error).

Important state fields:

| Field | Meaning |
| --- | --- |
| `_isReceiver` | `true` when `options.key` was supplied |
| `_keyHex` | public key hex after `ready()`; exposed by `get key()` |
| `_types` | `Set` of selected types for receiver; `null` means all (or sender) |
| `_store`, `_core` | Corestore and notification core |
| `_deliveryCore`, `_readCore` | receiver-local state cores |
| `_deliveredByIndex` | array where position `i` is the delivered notification ID or `null` |
| `_deliveredIndexById` | `Map<id, blockIndex>` for delivered notifications |
| `_persistedReadIds` | `Set` of notification IDs persisted as read |
| `_pendingReads` | in-flight `markAsRead` promises by ID |
| `_pendingWrites` | writes that `close()` must wait for |
| `_sendTail` | promise chain that serializes sender appends |
| `_drainPromise`, `_drainAgain` | single-flight receiver drain loop |
| `_swarm`, `_discovery` | network objects |
| `_rediscoverTimer` | 1-second receiver discovery refresh timer |

### `ready()`

- Rejects `CLOSED` after close starts.
- Idempotent: repeated/concurrent calls share `_readyPromise`.
- `_open()` validates options and storage.

**Receiver path** (`options.key` supplied, even if `undefined` means no key → sender):

1. Normalize key to 32 bytes + lowercase hex.
2. Normalize `types` only for receivers; `types` on sender rejects `INVALID_TYPES`.
3. Open Corestore.
4. Open remote notification core read-only by key: `store.get({ key })`.
5. Open local delivery core named `hypernotification-delivery-<keyHex>`.
6. Load and validate every delivery record sequentially.
7. Open local read core named `hypernotification-read-<keyHex>`.
8. Load and validate read IDs (no duplicates, no references to undelivered IDs).
9. Attach core event listeners.

**Sender path**:

1. Open named core `hypernotification` writable.
2. Set `_keyHex` from the core's public key.

If `_closing` becomes true during `ready()`, it throws `CLOSED`.

Why named local cores include the full receiver key hex: one receiver storage directory can
safely be reused conceptually, and state cannot be mixed between different subscriptions.
(Still, best practice is one storage directory per receiver instance/subscription.)

### `listen()`

Requires `ready()` to be settled successfully; otherwise `NOT_READY`.

- Creates `Hyperswarm`, optionally reusing `options.dht`.
- On every `'connection'`, calls `this._store.replicate(connection)`.
- Joins `this._core.discoveryKey` with:
  - sender: `{ server: true, client: false }`
  - receiver: `{ server: true, client: true }`
- Awaits `discovery.flushed()`.
- Marks `_listening = true`.
- For receivers: calls `core.update({ wait: false })`, starts drain, and starts rediscovery.

Why receiver is both server and client:

- `client: true` lets it discover/connect to the sender or other receivers.
- `server: true` lets it serve already downloaded blocks to other receivers, so a late receiver
  can catch up from an old receiver even if the sender is offline.

Why sender is server-only: it owns the signed log and does not need to query for it.

Why the rediscovery timer: Hyperswarm's normal discovery refresh interval is much longer than
typical app restarts. A restarted sender (or peer) may not be rediscovered quickly by an
already-listening receiver. Every second, the receiver refreshes discovery, triggers
`core.update({ wait: false })`, and schedules a drain. The timer is cleared in `close()`.

### `close()`

- Synchronous idempotent shell: sets `_closing = true`, `_closed = true`, `_listening = false`,
  stops the timer, stores one `_closePromise`.
- `_closeResources()` then:

  1. waits for `_readyPromise` (ignoring its error if close aborted it),
  2. detaches core listeners,
  3. destroys discovery,
  4. destroys swarm (which also destroys its DHT, including a supplied `options.dht`),
  5. if no swarm was ever created but `options.dht` exists, destroys that DHT,
  6. awaits `_listenPromise`,
  7. closes the notification core (this aborts blocked `core.get()` waits),
  8. awaits the current drain,
  9. waits all tracked pending writes in a loop,
  10. waits pending reads,
  11. closes delivery and read cores,
  12. closes Corestore.

Why closing the notification core before awaiting drain is useful: a drain may be blocked in
`core.get(index, { wait: true })` waiting for a remote block. Closing the core unblocks it, then
close drains pending writes safely.

All public methods reject `CLOSED` once closing has started. A notification handler can call
`markAsRead()` and `close()` synchronously; current delivery record writes are awaited so state
stays consistent.

---

## 5. Sender: validation, encoding and appending

### `send(input)`

1. `_requireReady()`; sender must not be closed/not ready.
2. Receiver call rejects `NOT_WRITABLE`.
3. Appends a job to `_sendTail`.
4. Inside the queued job, at execution time:
   - check `_closing`,
   - capture `index = this._core.length`,
   - call `encodeNotification(input, { keyHex, index, now: new Date() })`,
   - `await this._core.append(block)`,
   - return the public notification object.

Why queue sends: concurrent `send()` calls could read the same `core.length` before either
append finishes. The promise chain (`_sendTail`) guarantees call order and unique block indices.
Failures do not poison the queue: `_sendTail = operation.catch(() => {})`.

### `format.normalizeSendInput(input)`

- Input must be a plain object with no symbol keys.
- Only fields `type`, `title`, `body`, `data`, `priority` are allowed. Caller-supplied `id`,
  `time`, `v`, or unknown keys are rejected (`INVALID_NOTIFICATION`).
- `type` and `title` must be own required properties.
- Defaults: `body = ''`, `data = {}`, `priority = 'normal'`.
- Every validation failure is caught and wrapped as `INVALID_NOTIFICATION`.

### `normalizeKey(key)`

- 64 hex characters (upper or lower accepted, normalized lower), or
- exactly 32 bytes (`Uint8Array`/`Buffer` copied).
- Anything else rejects `INVALID_KEY` during `ready()`.

### `format.validateAndCloneData(data)`

Why so strict? `data` becomes untrusted JSON over the network and is written into local storage.
The validator:

- requires a plain object at the top level,
- allows only strings, finite numbers, booleans, `null`, arrays, plain objects,
- tracks active containers to reject cycles,
- counts container depth starting at 1 for the root object and rejects > 8,
- rejects sparse arrays, symbol keys, non-plain objects (`Date`, `Map`, class instances, ...),
- rejects keys `__proto__`, `constructor`, `prototype` at any depth,
- serializes once, checks UTF-8 byte length ≤ 2048,
- returns `JSON.parse(JSON.stringify(data))` as a detached clone.

Why clone: the caller might mutate their object after `send()`, and returned notification data
must not share references with internal/storage state.

### `format.encodeNotification`

Builds the exact stored field order:

```json
{"v":1,"id":"<key>:<index>","time":"<ISO UTC ms>","type":"...","title":"...","body":"...","data":{},"priority":"normal"}
```

- `id` is `${keyHex}:${index}` via `expectedId()`.
- `time` is `now.toISOString()` (24 chars with milliseconds).
- Encodes to UTF-8 bytes and checks total block size ≤ 16384 bytes **after escaping**.
- Returns `{ block, notification }` where `notification` omits `v` and contains a cloned `data`.

### `format.decodeBlock(raw, { keyHex, index })`

Order of checks:

1. must be `Uint8Array` → else `INVALID_FORMAT`,
2. raw byte length > 16384 → `OVERSIZED_BLOCK` (before UTF-8/JSON parsing),
3. JSON parse failure → `INVALID_JSON`,
4. must be plain object with exact 8 stored fields and no symbol keys → else `INVALID_FORMAT`,
5. `v` must be integer, exactly `1`; otherwise `INVALID_FORMAT` or `UNSUPPORTED_VERSION`,
6. validate `type`, `title`, `body`, `priority`, `time`, `data` using the shared validators
   (these throw their specific codes),
7. `id` must equal `${keyHex}:${index}` → else `ID_MISMATCH` (or `INVALID_FORMAT` if malformed).

Returns `{ notification }` without `v`.

Why exact fields: stored blocks are a canonical format. Allowing extra top-level fields would
make schema validation ambiguous and complicate future compatibility. Put custom metadata in
`data`.

### `format.assertTime`

- Requires exact `YYYY-MM-DDTHH:mm:ss.sssZ` shape (24 chars),
- `new Date(time)` must be valid and `date.toISOString() === time`.

This rejects impossible calendar dates like `2026-02-30` that JavaScript might otherwise roll
over or reject inconsistently.

---

## 6. Receiver: ledger loading, drain loop and filtering

### Loading local state

`_loadDeliveryLedger(keyHex)` loops `0 .. deliveryCore.length - 1`:

- reads each delivery record locally without waiting,
- `decodeDeliveryRecord(raw, index, keyHex)` ensures sequential index, version, exact shape,
  and that every non-null ID matches that exact source block index,
- fills `_deliveredByIndex[index]` and `_deliveredIndexById`.

`_loadReadState(keyHex)` loops read records:

- validates each read record,
- rejects duplicates,
- rejects IDs that are not in `_deliveredIndexById` (you cannot have read an undelivered item),
- fills `_persistedReadIds`.

Why separate cores:

- Delivery cursor must advance in exact source-block order and includes filtered/skipped `null`
  slots.
- Read state is a set-like collection of IDs (append-only records, idempotent by ID), independent
  of delivery progress.
- Rebuilding delivery state from source blocks would risk re-emitting notifications; keeping a
  local ledger makes restarts duplicate-free.
- Read state is device-local and private; it is never written to the shared notification core.

### Event triggers for draining

Attached only on receivers in `_attachCoreListeners()`:

- `core.on('append')` → schedule drain when listening.
- `core.on('peer-add')` → `core.update({ wait: false })` and schedule drain.
- Swarm connection handler → `core.update({ wait: false })` and schedule drain.

Why multiple triggers: Hypercore emits `'append'` when the remote length updates, which can
happen before blocks are downloaded; `peer-add`, connections, timer updates, and `get({wait:true})`
cover discovery/replication timing.

### Single-flight drain

`_scheduleDrain()`:

- ignores non-receivers, closing/closed, or not-listening instances,
- if a drain exists, sets `_drainAgain = true`,
- otherwise creates `_drainPromise = _runDrain()`.

`_runDrain()` loops while `_drainAgain` is set, calling `_drainAvailable()`.
All background errors are caught and contained; future events retry. This prevents overlapping
drains from delivering the same block twice.

### `_drainAvailable()` algorithm

```text
while not closing:
  index = _deliveredByIndex.length          # next unprocessed local slot
  if index >= core.length: stop             # nothing known locally yet

  raw = await core.get(index, { wait: true })   # wait for block download
      (on failure/closing: stop)

  try:
    decoded = decodeBlock(raw, keyHex, index)
    if type filter is null OR filter has decoded.type:
      notification = decoded
  catch err:
    warning = { code: err.code || 'INVALID_FORMAT', message, index }

  id = notification ? notification.id : null
  _deliveredByIndex.push(id)                 # make visible to event handlers
  if id: _deliveredIndexById.set(id, index)

  if notification: emit 'notification'
  else if warning: emit 'warning'            # filtered blocks emit nothing

  append delivery record {v:1,index,id} to deliveryCore and await tracked write
```

Why record `null` for filtered/skipped blocks: it advances the cursor past them. Otherwise one
filtered or malformed block would block every later block forever. It also means changing a
receiver's `types` on old storage won't retroactively deliver already-filtered blocks.

Why update in-memory maps before emitting: an event handler may synchronously call
`markAsRead(id)`, `unreadCount()`, or `list()` for the notification currently being delivered.
Those APIs need to see the delivered ID immediately. Persistence follows right after the event.

Why await the delivery write every iteration: keeps disk progress close to emitted events. A
clean shutdown waits these writes.

### Crash semantics

If the process crashes after `'notification'` is emitted but before the delivery record is
persisted, the next start can emit that one notification again. That is the documented
at-least-once window. Clean `close()` and clean restarts do not replay. Read-state records are
idempotent by notification ID.

### Handler errors

If a listener throws during `emit`, the error is captured, the delivery record is still
appended and awaited, then the error is rethrown into `_runDrain`, which contains it. Later
network/core events can continue draining remaining blocks.

---

## 7. Receiver read APIs

### `markAsRead(id)`

Synchronous validation:

- must be ready, receiver (sender → `NOT_RECEIVER`),
- `validateIdFormat(id, this._keyHex)` must pass (wrong key/malformed → `INVALID_ID`),
- ID must be in `_deliveredIndexById` (not filtered/skipped/future → `NOTIFICATION_NOT_FOUND`).

Then:

- if already in `_persistedReadIds`: resolve immediately (idempotent),
- if `_pendingReads` has the ID: return the same in-flight promise,
- otherwise append `{v:1,id}` to `_readCore`, track the write, await it, then add to
  `_persistedReadIds`.

Why pending map: two concurrent `markAsRead(sameId)` calls or a double click should not append
two records or race.

### `unreadCount()`

Counts entries in `_deliveredByIndex` that are non-null and not in `_persistedReadIds`.
It is in-memory and resolves immediately after validation.

### `list(options?)`

Validation (`_validateListOptions`):

- `undefined` allowed,
- must be a plain object,
- only keys `type` and `limit`,
- `type` if present and not `undefined` must be a valid type,
- `limit` if present and not `undefined` must be integer `1..500`.

Defaults: limit `50`, no type filter.

Behavior:

- If receiver has a type filter and requested `type` is not selected, returns `[]`.
- Iterates `_deliveredByIndex` backwards (newest first).
- Skips `null` entries.
- Reads source block with `core.get(index, { wait: false })`; skips if unavailable/undecodable.
- Rechecks decoded ID matches ledger ID and optional type.
- Builds a new public object with `read: _persistedReadIds.has(id)`.

Why `wait: false`: `list()` lists delivered local history; it should not hang waiting for the
network. Why iterate from the end and stop at `limit`: avoids scanning all history for normal
newest-first queries and gives deterministic descending block-index order.

---

## 8. Error and warning strategy

There are three categories:

1. **Public method errors** — stable `.code` thrown by `ready`, `listen`, `send`, `markAsRead`,
   `unreadCount`, `list`, lifecycle. Examples: `INVALID_TYPES`, `INVALID_NOTIFICATION`,
   `NOT_READY`, `NOT_WRITABLE`, `NOT_RECEIVER`, `CLOSED`.
2. **Local state corruption** — `INVALID_CURSOR` (delivery ledger) and `INVALID_READ_STATE`
   (read ledger), thrown during `ready()`.
3. **Remote block problems** — reported through `'warning'` with `{ code, message, index }` and
   skipped by the cursor.

Background network/replication failures are swallowed and retried by future events; they do not
crash the process or reject an already-resolved `listen()`.

---

## 9. How the tests are written

### Command

```sh
npm test
# runs: brittle-node test/*.test.js

# one test file:
npx brittle-node test/format.test.js
```

Important: use `brittle-node`, not `npx brittle` (which may run Bare). Bare format tests can be
run separately:

```sh
node_modules/.bin/brittle-bare test/format.test.js
```

### Local test network

`test/helpers/testnet.js`:

1. picks a free UDP port,
2. starts `DHT.bootstrapper(port, '127.0.0.1')`,
3. creates ephemeral `DHT` nodes using `bootstrap: ['127.0.0.1:<port>']`,
4. passes a separate DHT node into each `Hypernotification` via `{ dht }`.

Every test cleans up in `finally`:

```js
if (receiver) await receiver.close().catch(() => {})
await sender.close().catch(() => {})
await net.destroy().catch(() => {})
await removeDir(dir)
```

`waitFor()` polls a predicate with a timeout, because discovery/catch-up is asynchronous.

### Test style

- Tests are **test-first**: write a failing test for the new behavior, run just that file, then
  implement until it passes, then run `npm test`.
- Format tests use fixed key/time so bytes and IDs are deterministic.
- Integration tests use real Corestore/Hyperswarm over loopback; they wait for events, then assert
  state.
- Tests never depend on the public DHT.
- Never weaken/delete existing assertions when adding a feature; add new assertions.

---

## 10. How to extend the package yourself

### Rule 0: first ask “does this belong in the library or in the app?”

Most app features belong in application code using existing `type` and `data`:

- message notifications, subscriptions, job events, alerts,
- custom UI templates, icons, routes, grouping,
- sender display names, entity IDs, deep links,
- localization,
- encryption of payloads before calling `send()`,
- per-app preferences and rate limiting.

Only change the library when you need a new reusable primitive, storage guarantee, protocol
field, validation rule, or receiver API.

---

### Recipe A: add a new notification category/event (no library change)

Use a namespaced `type` and document a small `data` shape:

```js
await sender.send({
  type: 'subscription.created',
  title: 'Subscription created',
  body: 'Pro plan',
  data: { subscriptionId: 'sub_42', plan: 'pro' },
  priority: 'normal'
})
```

On the receiver, route by `notification.type`. Filter with `types` in the constructor if the
receiver should ignore other types. No code changes in `src/` are needed.

Remember: changing `types` on existing receiver storage later does not replay blocks that were
already filtered and recorded as `null`. Use fresh receiver storage to replay history under a
different filter.

---

### Recipe B: add a new method to `Hypernotification`

Example: add `get(id)` to fetch one delivered notification with its read status.

1. Write a test first in `test/read-state.test.js` (or a new test file):
   - delivered ID returns the full object with `read`,
   - wrong core/malformed ID rejects `INVALID_ID`,
   - filtered/missing ID rejects `NOTIFICATION_NOT_FOUND`,
   - sender rejects `NOT_RECEIVER`,
   - mutation of returned `data` does not affect later calls.
2. Add the method to `src/hypernotification.js`:

```js
get (id) {
  try {
    this._requireReady()
    if (!this._isReceiver) {
      throw createError('NOT_RECEIVER', 'read state is only available to receivers')
    }
    if (!validateIdFormat(id, this._keyHex)) {
      throw createError('INVALID_ID', 'id must belong to this receiver core')
    }
  } catch (err) {
    return Promise.reject(err)
  }

  const index = this._deliveredIndexById.get(id)
  if (index === undefined) {
    return Promise.reject(createError('NOTIFICATION_NOT_FOUND', 'notification has not been delivered'))
  }

  return this._getDelivered(index, id)
}

async _getDelivered (index, expectedId) {
  const raw = await this._core.get(index, { wait: false })
  const { notification } = decodeBlock(raw, { keyHex: this._keyHex, index })
  if (notification.id !== expectedId) {
    throw createError('NOTIFICATION_NOT_FOUND', 'notification id mismatch in local storage')
  }
  return {
    id: notification.id,
    time: notification.time,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    data: notification.data,
    priority: notification.priority,
    read: this._persistedReadIds.has(notification.id)
  }
}
```

Note: `decodeBlock` creates fresh objects/data, so each call returns independent copies. Decide
how `get()` behaves if the block is unreadable locally or close races; for example catch close
with the same `_closed` check pattern used in `_list()`.
3. Update docs (`README.md`, `about.md`, `integrate-other-app.md`) and `CHANGELOG.md`.
4. Run `npm test` and optionally check the example smoke test.

Other useful method ideas following the same pattern:

- `markAllAsRead()` — iterate non-null delivered IDs and call `markAsRead(id)` sequentially
  (or bounded concurrency); keep it idempotent and test pending/duplicate calls.
- `clearReadState()` — would require a new local state core or a new record type/version; do not
  truncate an active core while writes are pending.
- `list({ priority })` — extend `_validateListOptions()` and `_list()` with a priority check and
  add tests for allowed values/unknown options/limit interactions.
- `getUnread()` — filter `list` results by `read === false`; still consider `limit` semantics
  (limit before or after filtering matters — write the test to decide).

---

### Recipe C: add a sender event or behavior

Example: emit a local `'sent'` event after a successful send:

1. Add test in `test/send-receive.test.js` or a new file: event fires once after append, has the
   notification, receiver still receives normally, no event on invalid send.
2. In `send()`'s queued operation:

```js
await this._core.append(encoded.block)
this.emit('sent', encoded.notification)
return encoded.notification
```

Be careful: event listener exceptions could reject `send()` after the block was appended. Decide
whether to contain listener errors like the receiver drain does, and document the semantics.

---

### Recipe D: add a new local ledger feature (e.g. archive/dismiss)

Follow the pattern in `src/state.js` and `src/hypernotification.js`:

1. Decide records and version: e.g. archive core `{ v: 1, id }`.
2. Choose a unique named core prefix, for example `hypernotification-archive-<keyHex>`.
3. Encode/decode records strictly with `encodeArchiveRecord` / `decodeArchiveRecord`; reject
   malformed data with a new stable code such as `INVALID_ARCHIVE_STATE`.
4. On receiver `ready()`, open the named core and load it; validate that IDs refer to delivered
   notifications and reject duplicates as appropriate.
5. Track writes with `_trackWrite()` so `close()` waits for them.
6. Add APIs, keep them idempotent, test restart persistence and corruption handling.
7. Do not mix archive/read state into the delivery core; it complicates cursor semantics and
   corruption recovery. Separate cores keep concerns and failure modes separate.

For a **hide/delete-from-inbox** feature, remember the sender core is append-only and shared:
you cannot delete a historical block for other receivers. Implement local hiding as your own
local state, and decide whether `list`/`unreadCount` skip hidden entries. True sender-side
deletion is impossible with this protocol once blocks are distributed.

---

### Recipe E: change or add notification fields (schema evolution)

Because `decodeBlock` requires **exactly** the v1 field set, adding a top-level field is a
breaking protocol change:

- Old receivers will reject new blocks with `UNSUPPORTED_VERSION` or `INVALID_FORMAT`.
- You must never break reading of stored v1 blocks/fixtures.

**Preferred backward-compatible option:** put extra metadata inside `data`.

**If you truly need a new top-level field (v2):**

1. Keep all v1 validation and fixtures intact. Introduce separate version constants, e.g.
   `NOTIFICATION_FORMAT_VERSION = 2` and `STATE_FORMAT_VERSION = 1` (today one
   `FORMAT_VERSION` is shared, so splitting these is the first refactor).
2. Add `STORED_FIELDS_V2`, v2 encoder/decoder, and v2-specific limits/validation.
3. Make `decodeBlock` dispatch by `parsed.v`:
   - `v === 1` → existing v1 validator/behavior,
   - `v === 2` → v2 validator,
   - other → `UNSUPPORTED_VERSION`.
4. Sender `send()` can either use v2 for everything once released (noting old receivers skip
   new blocks with warnings) or provide an explicit version/feature option. Decide how new
   fields are generated/defaulted and whether caller can supply them.
5. v1 fixtures must still decode; add v2 fixtures.
6. Update tests for cross-version behavior: v1 receiver on v2 sender (warnings/skips), v2 receiver
   on v1 history (reads old blocks), restart persistence.
7. Update docs/changelog. Do not bump package version or publish without explicit approval.

If you instead only need to expose a helper on `send()`, e.g. `send(buildFinished(...))`, write
the helper in application code or in a separate module; no wire change is needed.

---

### Recipe F: change limits or validation rules

Example: allow 8192-byte bodies.

1. Change `MAX_BODY_BYTES` in `src/constants.js` (watch the overall 16384-byte block limit — a
   body near 8192 plus large titles/data still must fit).
2. Update validation tests in `test/format.test.js` and `test/validation.test.js` at the exact
   boundary (limit passes, limit + 1 rejects, multibyte UTF-8 counts bytes not characters).
3. Consider compatibility: old receivers still enforce the old limit and will warn/skip blocks
   that exceed it. That is a protocol compatibility decision; if you need broad compatibility,
   keep old limits or bump format version.
4. Update README/about docs. Keep stored v1 block size limit consistent when decoding historical
   data unless you intentionally version it.

For new error codes:

- use `createError('NEW_CODE', 'message')` in the relevant validator/API,
- decide whether remote blocks expose it via `'warning'.code` or local `send()` wraps it into
  `INVALID_NOTIFICATION` (remember the `normalizeSendInput` catch),
- add tests asserting `err.code`, and document it in README/about.

---

### Recipe G: encryption for private notifications

`hypernotification` stores plaintext blocks readable by anyone with the sender public key. To add
confidentiality, do it at the application layer or design a v2 format:

1. Derive or distribute a symmetric key out-of-band (never put it in the notification core).
2. Encrypt `body` and sensitive parts of `data` using an authenticated cipher (e.g. AES-GCM) with
   a random nonce per notification.
3. Store ciphertext/algorithms/nonce in `data` (remember the 2048-byte serialized limit and JSON
   strings/array constraints) or add a v2 binary-friendly field.
4. Keep a generic `type`/`title` or decide those remain metadata; type filters need readable
   `type` because the receiver selects before app emission.
5. Decrypt in the receiver event handler and handle authentication failures as app-level errors
   (do not mark read or navigate on failure).

Adding encryption directly to `src/format.js` requires designing key management and nonce/IV
rules; the package currently has no key exchange or identity system.

---

### Recipe H: multiple writers / multi-peer feeds

A single Hypercore has one writer key. Receivers cannot append to the sender core. Options:

- **One sender per peer/service:** give each writer its own storage and sender key, publish a
  directory of keys, and have the receiving app open one `Hypernotification` receiver per key
  (each with its own storage directory and optional `types`).
- **Designated writer:** P2P peers send application events to one writer process/service that
  owns the sender key and publishes them into the single feed. That writer is an availability and
  trust dependency.
- **Per-topic feeds:** one sender key per topic/category when you want independent orderings,
  histories, or subscription lifecycles.

Do not try to copy the sender's secret key to multiple processes; concurrent writers to the same
Hypercore are not supported by this design and could fork/corrupt the intended ordered feed.

---

### Recipe I: Electron / UI additions

`examples/electron/` follows the `hello-pear-electron` shape:

```text
renderer/app.js
  ↔ window.bridge (preload.js)
  ↔ electron/main.js
  ↔ FramedStream(Bare.IPC)
  ↔ workers/main.js (Bare CommonJS, requires hypernotification)
```

- Worker owns the `Hypernotification` instance and forwards JSON messages
  (`ready`, `notification`, `warning`, `notifications`, `sent`, etc.).
- Electron main inspects worker JSON; `type: 'notification'` shows a native desktop `Notification`.
- Renderer sends `init`/`send`/`list`/`unreadCount`/`markRead` messages through the bridge.

To add an action:

1. Add worker message handling in `examples/electron/workers/main.js`.
2. Add renderer UI call in `renderer/app.js`.
3. If main process must react (sound, tray badge, click action), handle it in
   `electron/main.js` when forwarding the worker IPC data.
4. The example is separate from package runtime files; it depends on the host template's
   Electron/Pear dependencies.

---

## 11. Common pitfalls when modifying the code

1. **Do not add `node:*` imports or ESM to `src/` or `index.js`.** `test/module.test.js` enforces
   CommonJS/no `node:` in runtime files. Use `b4a`, `bare-events`, or runtime-neutral packages.
2. **Never share one `storage` directory between two live instances** (Corestore expects one
   writer/open instance). Never share a supplied `options.dht` between instances; `close()`
   destroys it.
3. **Attach `'notification'`/`'warning'` listeners before `listen()`**, because catch-up drains
   asynchronously as soon as discovery starts.
4. **Use fresh receiver storage to replay history under a new `types` filter.** Filtered blocks
   are recorded as `null` and never redelivered.
5. **Keep ordering by block index.** Do not sort by `time` in storage/ledger logic; sender clocks
   can be wrong or skewed. `time` is display metadata only.
6. **Do not change state core names or record shapes casually.** Existing user storage depends on
   them. If you must migrate, version the records and read old formats; corrupted state currently
   fails closed on purpose.
7. **Use `_trackWrite()` for every durable write** that should be awaited by `close()`. Otherwise
   close may release the store before a write settles.
8. **Keep `send()` serialized** through `_sendTail`; appending in parallel can assign duplicate
   IDs.
9. **Contain background errors carefully.** Discovery/replication failures are intentionally
   swallowed; a new failure path should not create unhandled rejections in Node/Bare.
10. **Don’t assume catch-up works when all copy holders are offline.** Receivers can only
    replicate blocks from an online sender or another online receiver that already has them.
11. **Don’t mutate objects returned by `list()`/events and expect internal state to change.**
    They are fresh decoded/copied objects. Mutating `notification.data` in an event only affects
    that object.
12. **Keep the public API read-side local.** Read state is never sent to the sender. Adding
    read receipts/cross-device sync requires a separate protocol/feed design.

---

## 12. Manual verification checklist

After changing code:

```sh
npm test
node_modules/.bin/brittle-bare test/format.test.js
```

Optionally verify Bare loading:

```sh
bare -e "const H = require('./'); const h = new H('/tmp/hn-test'); h.ready().then(() => h.close()).then(() => console.log('ok')).catch(console.error)"
```

And optionally run the two-terminal example from the repository root:

```sh
rm -rf hypernotification-data
# terminal 1
node examples/sender.js
# terminal 2 (use key printed by terminal 1, no extra words)
node examples/receiver.js <key>
```

Remember that extra arguments after `<key>` are **type filters**, not message text.
`examples/sender.js` sends type `message`.

---

## 13. Suggested reading order for understanding the source

1. `src/constants.js` and `src/errors.js` — vocabulary and limits.
2. `src/format.js` — the notification contract and validation.
3. `src/state.js` — local ledger contracts.
4. `src/hypernotification.js` constructor → `ready()` → `listen()` → `send()` → receiver drain
   → read APIs → `close()`.
5. `test/format.test.js` and `test/validation.test.js` — exact input/output expectations.
6. `test/send-receive.test.js`, `test/offline-catchup.test.js`, `test/read-state.test.js` —
   end-to-end behavior and timing.
7. `examples/` — how an app wraps it.

When adding a feature, start with a failing test, then change the smallest module responsible for
the behavior (format vs state vs lifecycle/network vs app), then run the full suite and update
the docs/changelog. Keep the version at `0.1.0` unless a version bump is explicitly requested.
