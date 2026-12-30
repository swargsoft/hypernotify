# API Reference

This page documents the public core API, notification format, errors, helper Node API, helper CLI,
and helper config file. For installation see [Installation](installation.md), and for helper
platform behavior/paths see the [Helper Guide](helper-guide.md).

- [Core API](#core-api)
  - [`new Hypernotification(storage, options?)`](#new-hypernotificationstorage-options)
  - [`key`](#key)
  - [`ready()`](#ready)
  - [`listen()`](#listen)
  - [`send(input)`](#sendinput)
  - [`markAsRead(id)`](#markasreadid)
  - [`unreadCount()`](#unreadcount)
  - [`list(options?)`](#listoptions)
  - [`close()`](#close)
  - [Events](#events)
  - [Notification format and limits](#notification-format-and-limits)
  - [Delivery cursor, read state, and crash semantics](#delivery-cursor-read-state-and-crash-semantics)
  - [Core error and warning codes](#core-error-and-warning-codes)
- [Helper API](#helper-api)
  - [`enable(props, options?)`](#enableprops-options)
  - [`disable(props, options?)`](#disableprops-options)
  - [`status(props, options?)`](#statusprops-options)
  - [`install(input, options?)`](#installinput-options)
  - [`stop(input, options?)`](#stopinput-options)
  - [`uninstall(input, options?)`](#uninstallinput-options)
  - [Helper options (second argument)](#helper-options-second-argument)
  - [Helper config file and daemon](#helper-config-file-and-daemon)
  - [Helper error codes](#helper-error-codes)
- [Helper CLI](#helper-cli)

## Core API

Load the core package with:

```js
const Hypernotification = require('hypernotification')
```

`require('hypernotification')` exports the `Hypernotification` class. The package is CommonJS
and has no ESM entry.

### `new Hypernotification(storage, options?)`

Creates a sender or receiver instance. Constructor validation errors are reported asynchronously
when `ready()` is awaited.

| Parameter | Required | Type | Description |
| --- | --- | --- | --- |
| `storage` | yes | non-empty string or Corestore-compatible storage object | Persistent local data directory/object. Reusing a sender's storage preserves its key and history. Reusing a receiver's storage/key preserves downloaded blocks, delivery progress, and read state. |
| `options` | no | object | Receiver and networking options. A non-object value rejects `ready()` with `INVALID_STORAGE`. |

`options` fields:

| Field | Required | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `key` | receiver only | 64-character hex string (case-insensitive) or 32-byte `Uint8Array`/`Buffer` | none | Omit for a sender (writable core created/opened under `storage`). Supply to create a receiver that opens the sender core read-only. Invalid values reject `ready()` with `INVALID_KEY`. |
| `types` | receiver only | array of up to 128 valid type strings | omitted = all types | Deduplicated in order. `[]` receives no notifications. Valid types are strings of 1–64 UTF-8 bytes, already trimmed, with no ASCII control characters. Supplying `types` to a sender or an invalid array rejects `ready()` with `INVALID_TYPES`. |
| `dht` | no | HyperDHT-compatible node | new public-network DHT via Hyperswarm | Advanced: pass to Hyperswarm for a private/test network. The package owns and closes/destroys the supplied node during `close()`, so do not share one node between instances. |

Role rules:

- Without `key`, the instance is a **sender**. `send()` is allowed; `markAsRead()`,
  `unreadCount()`, and `list()` reject `NOT_RECEIVER`.
- With `key`, the instance is a **receiver**. `send()` rejects `NOT_WRITABLE`; read/list methods
  are allowed. A sender does not emit its own sent notifications.

### `key`

Getter. `null` before `ready()` resolves. After readiness, a lowercase 64-character hex string:
the sender core's public key for a sender, or the normalized subscription key for a receiver.
The sender key is stable when the same storage is reopened.

### `ready()`

Opens the Corestore, notification core, and—for receivers—the delivery ledger and read-state
ledger. Does not start network discovery; call `listen()` for that.

- Returns: `Promise<void>`
- Idempotent: repeated/concurrent calls share the readiness operation.
- Rejects: `INVALID_STORAGE`, `INVALID_KEY`, `INVALID_TYPES`, `INVALID_CURSOR` (corrupted
  delivery ledger), `INVALID_READ_STATE` (corrupted read state), `CLOSED`, or storage errors.

### `listen()`

Requires `ready()` to have resolved; otherwise rejects `NOT_READY`. Joins Hyperswarm on the core's
discovery key and replicates the Corestore over every connection.

- **Sender:** joins as server only (`server: true, client: false`) and waits for the topic announce.
- **Receiver:** joins as both server and client (`server: true, client: true`) so it can discover
  peers and serve blocks it already has to other receivers, even when the original sender is
  offline.
- Returns: `Promise<void>`
- Idempotent for repeated/concurrent calls.
- Attach `'notification'` and `'warning'` listeners before calling `listen()` so initial catch-up
  events are not missed. Catch-up runs asynchronously after discovery starts.

### `send(input)`

Sender-only method that validates and appends one notification block.

- Requires `ready()` (`NOT_READY` before it resolves; `CLOSED` after close begins).
- Calling `listen()` is what makes appended notifications reachable to receivers; `send()` may be
  called before or after `listen()`.
- Concurrent sends are serialized in call order.
- Returns: `Promise<Notification>` resolving to the stored public object
  `{ id, time, type, title, body, data, priority }` (no stored-only `v`).
- Rejects: `INVALID_NOTIFICATION`, `NOT_READY`, `NOT_WRITABLE`, `CLOSED`.

`input` must be a plain object accepting **exactly** these fields:

| Field | Required | Type | Default | Validation |
| --- | --- | --- | --- | --- |
| `type` | yes | string | — | 1–64 UTF-8 bytes, no ASCII control characters, no leading/trailing whitespace |
| `title` | yes | string | — | 1–256 UTF-8 bytes, no ASCII control characters |
| `body` | no | string | `''` | 0–4096 UTF-8 bytes; newlines allowed |
| `data` | no | plain JSON object | `{}` | Top-level plain object; compact serialized UTF-8 JSON ≤ 2048 bytes; nesting depth ≤ 8; only JSON strings, finite numbers, booleans, `null`, arrays, and plain objects; no cycles, `undefined`, functions, symbols, BigInt, non-finite numbers, sparse arrays, or non-plain objects; keys `__proto__`, `constructor`, and `prototype` are rejected at any depth |
| `priority` | no | string | `'normal'` | Exact value `'low'`, `'normal'`, or `'high'` |

Caller-supplied `id`, `time`, or `v`, unknown keys, missing required fields, symbol keys, wrong
field types, and invalid values reject with `INVALID_NOTIFICATION` and append nothing. The
encoded block must be ≤ **16384 bytes**; an oversized encoded notification also rejects
`INVALID_NOTIFICATION`.

The package generates:

- `id`: `<sender-key-hex>:<zero-based-block-index>` (lowercase key hex; canonical decimal index;
  unique per sender core and globally unique via the key prefix)
- `time`: UTC ISO 8601 with milliseconds `YYYY-MM-DDTHH:mm:ss.sssZ` from the sender's clock
  (informational metadata; ordering comes from block index)

### `markAsRead(id)`

Marks a **delivered** notification read in this receiver's local read-state ledger.

- Receiver only (`NOT_RECEIVER` on a sender).
- `id` must be a string with this receiver core's 64-char key prefix and canonical block-index
  suffix; otherwise rejects `INVALID_ID`.
- The notification must already have been delivered to this receiver (valid, type-selected,
  processed). Filtered, skipped, future, or foreign IDs reject `NOTIFICATION_NOT_FOUND`.
- Works when called from inside the `'notification'` handler for the notification being delivered.
- Idempotent: marking an already-read ID resolves without adding another record.
- Persists before resolving. Does not move the delivery cursor, emits no events, and sends nothing
  to the sender.
- Returns: `Promise<void>`
- Rejects: `NOT_READY`, `NOT_RECEIVER`, `INVALID_ID`, `NOTIFICATION_NOT_FOUND`, `CLOSED`.

### `unreadCount()`

Receiver-only method that returns the number of delivered, valid, type-selected notifications
not marked read locally.

- Delivered notifications are unread by default.
- Filtered-out and skipped blocks are not counted.
- Returns: `Promise<number>`
- Rejects: `NOT_READY`, `NOT_RECEIVER`, `CLOSED`.

### `list(options?)`

Receiver-only method returning delivered notifications, **newest first** (descending block
index), with local read status.

- Returns: `Promise<Array<{ id, time, type, title, body, data, priority, read }>>`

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

`options`:

| Option | Required | Type | Default | Rules |
| --- | --- | --- | --- | --- |
| `type` | no | string | no filter | Valid notification type; returns only delivered notifications of that exact type. A valid type not selected by this receiver returns `[]`. |
| `limit` | no | integer | `50` | Integer from `1` to `500` inclusive. |

Unknown options, invalid `type`, or invalid `limit` reject `INVALID_LIST_OPTIONS`. Returned
objects are fresh copies safe to mutate. Only delivered notifications appear; filtered or skipped
blocks never do. Rejects `NOT_READY`, `NOT_RECEIVER`, `INVALID_LIST_OPTIONS`, or `CLOSED` if close
begins while listing.

### `close()`

Idempotent and safe before or during `ready()`/`listen()`.

- Stops discovery, timers, and replication.
- Aborts pending remote reads, waits for already-accepted delivery/read writes and the delivery
  record for any already-emitted notification, and releases swarm, DHT (when owned), cores, and
  Corestore.
- No `'notification'` events are emitted after close begins.
- Returns: `Promise<void>` (same promise for repeated calls).
- All public methods reject `CLOSED` after close begins.

### Events

The instance extends `bare-events` `EventEmitter`, providing `.on`, `.once`, `.off`, etc. in both
Node and Bare.

| Event | Listener argument | When |
| --- | --- | --- |
| `'notification'` | `{ id, time, type, title, body, data, priority }` | Emitted in block-index order for each newly delivered valid block whose type is selected. The sender does not emit its own sent notifications. There is no `read` property on the event object. |
| `'warning'` | `{ code, message, index }` | Emitted for skipped invalid, unsupported, or oversized remote blocks (including the old unreleased title/body-only draft shape). Skipped blocks still advance the delivery cursor so one bad block cannot wedge the stream; they are never listed, counted unread, or markable. |

Attach listeners before `listen()` to avoid missing initial catch-up events. Malformed remote
blocks are reported through `'warning'`, never `'notification'`. Background network failures are
contained; startup/storage failures reject `ready()`/`listen()`.

### Notification format and limits

Each notification is one UTF-8 JSON Hypercore block in a single core. Stored v1 blocks contain
exactly these fields:

```json
{"v":1,"id":"<64-char-sender-key-hex>:0","time":"2026-12-26T12:34:56.789Z","type":"build.finished","title":"Build finished","body":"All checks passed.","data":{"branch":"main"},"priority":"high"}
```

| Stored field | Type | Validation |
| --- | --- | --- |
| `v` | integer | Exactly `1` |
| `id` | string | Package-generated `<core public key lowercase hex>:<zero-based block index>`; canonical decimal index |
| `time` | string | Package-generated ISO 8601 UTC with milliseconds; must be a real calendar timestamp |
| `type` | string | Required on send; 1–64 UTF-8 bytes; no ASCII control characters; trimmed |
| `title` | string | Required on send; 1–256 UTF-8 bytes; no ASCII control characters |
| `body` | string | Optional on send, stored as `''` if omitted; 0–4096 UTF-8 bytes |
| `data` | JSON object | Optional on send, stored as `{}` if omitted; rules as in `send(input)` |
| `priority` | string | Optional on send, stored as `'normal'` if omitted; `'low'`, `'normal'`, or `'high'` |

Size limits:

| Limit | Value |
| --- | --- |
| Type | 1–64 UTF-8 bytes |
| Title | 1–256 UTF-8 bytes |
| Body | 0–4096 UTF-8 bytes |
| Data serialized JSON | ≤ 2048 UTF-8 bytes |
| Data nesting depth | ≤ 8 |
| Type filter entries | ≤ 128 |
| Total encoded block | ≤ 16384 bytes (16 KiB) |
| List default / maximum limit | 50 / 500 |

The total block limit is checked after canonical encoding on send and before JSON parsing on
receive; JSON escaping counts toward it. Version 1 decoding requires the exact stored field set.
Malformed or old draft-shape blocks are skipped with `'warning'`. Fixture tests decode stored v1
blocks to guard format compatibility.

### Delivery cursor, read state, and crash semantics

Two separate local state cores are maintained per receiver under its storage directory:

1. **Delivery ledger/cursor:** one small versioned record per processed source block, storing the
   block index and either the delivered notification ID or `null` for filtered/skipped blocks. The
   cursor advances sequentially and prevents re-emitting notifications after a clean restart.
2. **Read state:** a separate local ledger of delivered notification IDs explicitly marked with
   `markAsRead(id)`. Delivery does not mark anything read. `unreadCount()` and `list().read`
   combine delivery records with local read state.

Type filters apply when each block is processed: a block of an unselected type is recorded as
`null`, advances the cursor, and is not retroactively delivered if you later restart with a wider
filter. Use fresh receiver storage to replay history with a new filter. Skipped malformed or
unsupported blocks are recorded the same way.

Read state is local to each receiver device; it is never written to the notification core, never
sent to the sender, and different receivers have independent read state for the same notification
ID. Corrupted local state fails closed on `ready()` (`INVALID_CURSOR` or `INVALID_READ_STATE`)
instead of silently replaying or skipping history.

Clean close/restart is duplicate-free for delivery and preserves read state. Across an abrupt
process crash between emitting a notification and persisting its delivery record, that one
notification may be emitted again on the next start (at-least-once across crashes). Read-state
records are idempotent by ID.

### Core error and warning codes

Operational failures reject with a `HypernotificationError` (`Error` subclass) carrying a stable
`.code` and optional `.cause`.

| Code | Meaning |
| --- | --- |
| `INVALID_STORAGE` | Missing/invalid storage argument or non-object options |
| `INVALID_KEY` | Key is not a 64-character hex string or exactly 32 bytes |
| `INVALID_TYPES` | Invalid `types` array, or `types` supplied to a sender |
| `INVALID_NOTIFICATION` | Invalid `send()` input or oversized encoded notification |
| `INVALID_LIST_OPTIONS` | Invalid `list()` options, type, or limit |
| `INVALID_ID` | Malformed ID or ID belonging to another core |
| `NOTIFICATION_NOT_FOUND` | ID has not been delivered to this receiver |
| `INVALID_CURSOR` | Corrupted local delivery ledger |
| `INVALID_READ_STATE` | Corrupted local read-state ledger |
| `NOT_READY` | Method called before `ready()` resolved |
| `NOT_WRITABLE` | `send()` called on a receiver |
| `NOT_RECEIVER` | Read/list/unread method called on a sender |
| `CLOSED` | Instance is closed/closing |

Validation failures inside `send()` are wrapped as `INVALID_NOTIFICATION`; the message describes
the specific field problem (for example `type must be 1-64 UTF-8 bytes...`). Decoding malformed
remote blocks produces warning codes including `INVALID_FORMAT`, `INVALID_JSON`,
`UNSUPPORTED_VERSION`, `OVERSIZED_BLOCK`, `ID_MISMATCH`, `INVALID_TYPE`, `INVALID_TITLE`,
`INVALID_BODY`, `INVALID_PRIORITY`, `INVALID_DATA`, and `INVALID_TIME`.

## Helper API

The helper is a separate background receiver with its own storage, login startup registration, and
platform popup notifier. Load it with:

```js
const helper = require('hypernotification/helper')
```

`require('hypernotification/helper')` is **Node-only** (it uses `node:fs`, `node:path`, `node:os`,
and `node:child_process`). Call it from a Node app or the Electron main process, not from a
browser/bundle/renderer without IPC or from Bare. Importing it has no side effects.

All async helper functions return promises and reject with `HypernotificationError` carrying
`.code`. Paths, platform commands, and popup identity behavior are detailed in the
[Helper Guide](helper-guide.md).

### `enable(props, options?)`

One app-facing call to turn desktop notifications on for an app.

`props` fields (unknown fields reject `INVALID_HELPER_CONFIG`):

| Property | Required | Default | Rules |
| --- | --- | --- | --- |
| `key` | yes | — | String of exactly 64 hex characters (case-insensitive). Use `sender.key` after `await sender.ready()`. Missing/invalid rejects `INVALID_HELPER_CONFIG`. |
| `appId` | yes | — | 1–64 chars, lowercase `[a-z0-9-]`, starts and ends with `[a-z0-9]`; rejects `default` and Windows device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`). Errors `INVALID_APP_ID`. |
| `appName` | no | none (OS default popup name) | Non-empty UTF-8 string ≤ 64 UTF-8 bytes; no leading/trailing whitespace; no control/bidi/line-break characters; no Windows reserved characters `<>:"/\|?*`; no trailing dot/space; not a Windows device name. Errors `INVALID_APP_NAME`. On macOS shown as notification subtitle. |
| `icon` | no | none (OS default icon) | Absolute local `.png` path (no URLs, no `file:` URLs, no relative paths, no control/NUL characters); readable regular file; non-empty; PNG magic bytes; ≤ 1,048,576 bytes (1 MiB). Errors `INVALID_ICON`. Validated PNG is copied into helper-owned per-app storage. |
| `types` | no | all types | Array of ≤ 128 valid notification type strings; duplicates removed; `[]` receives none. Invalid rejects `INVALID_HELPER_CONFIG`. |
| `appStorage` | no | none | Absolute path to the app's own storage folder. Must not equal, contain, or be inside helper storage (and vice versa); otherwise `HELPER_STORAGE_CONFLICT`. |

Behavior:

1. Validates props, the icon file (if supplied), config storage separation, and identity before
   writing any file or changing startup.
2. If the app's helper is already active with the same config, icon bytes, and daemon environment,
   it does nothing and returns current status with `enabled: true, changed: false`.
3. Otherwise it installs/updates that app's helper: copies the icon, writes config/startup (and
   Windows registry identity for custom branding), starts or restarts the daemon, and keeps
   receiver storage so previously delivered notifications are not replayed. Returns install
   result fields plus `enabled: true, changed: true, state: 'active'`.

Returns: `Promise<Object>` with current status fields plus `enabled: true` and `changed` boolean
(or install result fields when changed), including `state: 'active'` when enabled.

### `disable(props, options?)`

Stops an app's helper and removes its config and login startup. Receiver storage is kept unless
`purge: true`.

`props` fields (unknown fields reject `INVALID_HELPER_CONFIG`):

| Property | Required | Default | Rules |
| --- | --- | --- | --- |
| `appId` | no | none (legacy single helper) | Same rules as `enable.appId` (`INVALID_APP_ID`). Pass the same `appId` used with `enable` to turn off that app. |
| `purge` | no | `false` | Boolean (`INVALID_HELPER_CONFIG` if not boolean). `true` deletes helper receiver storage as well as config/startup. |

Returns: `Promise<Object>` — uninstall result fields (OS-specific) plus `enabled: false`:

- Common: `ok`, `service`, `removedConfig`, `removedIcon`, `purgedStorage`, `storagePreserved`,
  `storage`, `configPath`, and `appId` when scoped to one app.
- Linux: `removedUnit`, `unitPath`.
- Windows: `removedStartup`, `removedIdentity`, `startupPath`.
- macOS: `removedUnit`, `startupPath`, `plistPath`, `label`.

### `status(props, options?)`

Read-only status check. Never returns the full key or starts/stops anything.

`props`: `{ appId? }`. `appId` follows the same rules as `enable.appId` (`INVALID_APP_ID`); omit it
for the legacy helper.

Returns: `Promise<Object>` with:

| Field | Description |
| --- | --- |
| `state` | `'active'`, `'inactive'`, or `'not-installed'` |
| `installed` | Boolean indicating whether the startup entry/unit/plist exists |
| `keySummary` | `null` or `first-12-chars + '...' + last-4-chars`; never the full key |
| `storage` | Configured helper storage path (or resolved default if no valid config) |
| `types` | Configured type array, or `null` when omitted (all types) |
| `appStorage` | Configured app storage path, or `null` |
| `configPath` | Config file path |
| `configStatus` | `'ok'`, `'missing'`, or `'invalid'` |
| Linux fields | `unitPath` |
| Windows fields | `startupPath`, `startupCommand` (or `null`) |
| macOS fields | `startupPath`, `plistPath`, `label` |
| Per-app fields (when `appId` requested or configured) | `appId`, `appName` (or `null`), `identity` (`'custom'` or `'fallback'`); Windows also `aumid` when custom identity is configured |

State is derived from the OS service manager/startup state: Linux `systemctl --user is-active`,
Windows startup Run value + PID file process check, macOS `launchctl print` running state. If the
startup entry/unit/plist is absent, state is `not-installed`.

### `install(input, options?)`

Low-level install function used by `enable` and the CLI. Same validation/writes as `enable` but
always performs an install/update and returns the platform install result rather than the
`enabled`/`changed` wrapper.

`input` fields (unknown fields reject `INVALID_HELPER_CONFIG`): `key` (required, 64 hex),
`types?`, `appStorage?`, `appId?`, `appName?` (requires `appId`), `icon?` (requires `appId`).
If `appName` is passed without `appId`, errors `INVALID_HELPER_CONFIG`. `appId`/`appName`/`icon`
must satisfy the same rules as `enable`; invalid icon files reject `INVALID_ICON` before writes.

Common return fields: `ok: true`, `service: 'hypernotification-helper'`, `keySummary`, `types`
(array or `null`), `storage`, `appStorage` (path or `null`), `configPath`.
Additional fields:

- Linux: `unitPath`; app installs add `appId`, `appName`, `identity`.
- Windows: `startupPath`, `startupCommand`, `restarted`; app installs add `appId`, `appName`,
  `identity`.
- macOS: `startupPath`, `plistPath`, `label`, `restarted`; app installs add `appId`, `appName`,
  `identity`.

On Linux, failed `systemctl` operations roll back config/unit/icon. On Windows custom identity
failures roll back and reject `POPUP_IDENTITY_FAILED`; system service command failures reject
`SERVICE_COMMAND_FAILED`. On macOS failed `launchctl bootstrap` restores config/plist/icon and the
previous LaunchAgent.

### `stop(input, options?)`

Stops the helper daemon/service without removing config, startup registration, or storage.

- `input`: `{ appId? }`; validates `appId` if supplied (`INVALID_APP_ID`). Omitted operates on the
  legacy helper.
- Returns: `{ stopped: boolean, state: 'inactive' | 'not-installed', configPath, storage, ... }`
  plus OS startup path fields (`unitPath` on Linux, `startupPath` on Windows, `startupPath`/
  `plistPath`/`label` on macOS) and `appId` when app-scoped.

### `uninstall(input, options?)`

Removes startup registration and config; receiver storage is preserved unless `purge: true`.

- `input`: `{ appId?, purge? }`; `purge` defaults to `false` if omitted. `appId` validates
  `INVALID_APP_ID`. Omitted operates on the legacy helper.
- Returns: `UninstallResult` fields listed under [`disable`](#disableprops-options), without the
  `enabled: false` property.
- Scoped to one app when `appId` is supplied; other apps and the legacy helper are untouched.

### Helper options (second argument)

Normal apps should omit the second argument. It exists for advanced/Electron use and tests and is
accepted by all top-level helper functions:

| Option | Description |
| --- | --- |
| `env` | Environment object used for path resolution and child processes (default `process.env`) |
| `paths` | Explicit resolved path object override |
| `pathApi` | Path implementation override (for tests/cross-platform generation) |
| `runSystemctl`, `runCommand` | Injectable OS command runner overrides |
| `spawn` | Injectable child-process spawn override |
| `isProcessRunning` | Injectable PID check (Windows) |
| `nodePath` | Absolute Node/Electron executable used in startup entries/daemon spawn; default `process.execPath` |
| `daemonPath` | Absolute `helper/daemon.js` path; default this package's daemon |
| `uid` | macOS UID for `gui/<uid>` targets; default `process.getuid()` |
| `platform` | Platform override (`linux`, `win32`, `darwin`) |
| `adapter` | Custom platform adapter object instead of automatic selection |
| `daemonEnv` | Object of string env vars to add only to the background daemon (validated names `[A-Za-z_][A-Za-z0-9_]*`, no control chars in values); invalid rejects `INVALID_SERVICE_OPTIONS` |
| `versions` | Version object used to detect Electron (`options.versions.electron`); default `process.versions` |

Electron runtime support: when `process.versions.electron` is present (and `daemonEnv` does not
already set `ELECTRON_RUN_AS_NODE`), the helper adds `ELECTRON_RUN_AS_NODE=1` to the daemon startup
entry (`Environment=` in Linux systemd unit, `EnvironmentVariables` in macOS LaunchAgent plist, a
generated PowerShell launcher referenced by the Windows `Run` value) and to the immediately
spawned daemon environment. The Electron app process environment itself is not modified. If the
app disables Electron's `runAsNode` fuse, Electron ignores this variable; pass a real Node 20+
`nodePath` and an unpacked `daemon.js` `daemonPath` instead.

### Helper config file and daemon

The helper config is JSON with version `1` and these allowed fields:

| Field | Required | Rules |
| --- | --- | --- |
| `v` | yes | Exactly `1` |
| `key` | yes | 64 hex characters; normalized to lowercase |
| `storage` | yes | Absolute path to helper receiver storage |
| `types` | no | Array of ≤ 128 valid notification types; duplicates removed |
| `appStorage` | no | Absolute app storage path; must not equal/contain/be inside `storage` |
| `appId` | no | Valid app ID; required before `appName`/`icon` |
| `appName` | no | Valid app name; requires `appId` |
| `icon` | no | Absolute path to copied PNG; requires `appId` |

Unknown fields, symbol keys, non-plain objects, non-JSON, invalid fields, or non-absolute paths
reject `INVALID_HELPER_CONFIG`. Missing config file rejects `HELPER_CONFIG_NOT_FOUND` when loaded
explicitly.

Manual daemon run without startup registration:

```sh
node helper/daemon.js --config /absolute/path/to/helper-config.json
```

The daemon opens a receiver using the config key/types/storage, logs warnings and popup failures
without stopping, forwards `'notification'` events to the platform notifier, and closes cleanly on
`SIGINT`/`SIGTERM`. Popup failures are reported as `NOTIFY_FAILED` internally and logged; they do
not stop the receiver loop. Exit status is non-zero for startup/config errors. The daemon uses the
public Hyperswarm DHT by default.

The Windows notifier logs its Setting (PowerShell command, AppUserModelID, script path) and
PowerShell stderr; custom identity failure logs `POPUP_IDENTITY_FALLBACK` and retries with the
built-in PowerShell identity. The macOS notifier logs its osascript setting and failures as
`NOTIFY_FAILED`. Linux `notify-send` reads the notification title/body/urgency and optional
`--app-name`/`--icon`.

### Helper error codes

| Code | Meaning |
| --- | --- |
| `INVALID_HELPER_CONFIG` | Invalid `enable`/`disable`/`install` options, invalid key/types, bad config file, or non-boolean purge |
| `INVALID_APP_ID` | App ID fails format/reserved-name validation |
| `INVALID_APP_NAME` | App name fails UTF-8 length/whitespace/character/device-name validation |
| `INVALID_ICON` | Icon path is not an absolute local `.png`, missing, unreadable, non-regular, empty, not PNG, or > 1 MiB |
| `HELPER_STORAGE_CONFLICT` | Helper storage and `appStorage` are equal or nested in either direction |
| `HELPER_CONFIG_NOT_FOUND` | Config file does not exist when explicitly loaded |
| `INVALID_SERVICE_OPTIONS` | Invalid service option/override/daemon env value, bad path, invalid uid, etc. |
| `SERVICE_COMMAND_FAILED` | `systemctl`, `reg.exe`, `taskkill.exe`, `launchctl`, or daemon spawn command failed |
| `POPUP_IDENTITY_FAILED` | Windows custom identity registry write/readback failed during install (rolls back) |
| `STARTUP_COMMAND_TOO_LONG` | Windows `Run` command would exceed the 260-character limit |
| `NOTIFY_FAILED` | Platform popup command failed (logged by daemon; does not stop daemon) |
| `UNSUPPORTED_PLATFORM` | Platform is not one of `linux`, `win32`, `darwin` |
| `INVALID_CLI_ARGS` | CLI missing/duplicate/unknown flags, missing values, invalid `--types`, etc.; also prints usage |

`helper/cli.js` prints helper errors as `hypernotification helper: <message> [CODE]` on stderr and
sets exit status 1. It prints usage after `INVALID_CLI_ARGS`.

## Helper CLI

From a repository checkout use `node helper/cli.js`; from an app depending on the package use
`npx hypernotification-helper` (or `node node_modules/hypernotification/helper/cli.js`).

### Usage

```text
Usage:
  node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>]
    [--app-id <id> [--app-name <name>] [--icon <absolute-png-path>]]
  node helper/cli.js stop [--app-id <id>]
  node helper/cli.js status [--app-id <id>]
  node helper/cli.js uninstall [--app-id <id>] [--purge]
  node helper/cli.js help
```

`help`, `--help`, and `-h` print this usage.

### Commands and flags

| Command | Flags | Rules |
| --- | --- | --- |
| `install` | `--key <key>` (required), `--types <a,b>` (optional), `--app-storage <path>` (optional), `--app-id <id>` (optional), `--app-name <name>` (optional, requires `--app-id`), `--icon <absolute-png-path>` (optional, requires `--app-id`) | `--key` must be non-empty and a valid 64-hex key. `--types` splits on commas, trims entries, rejects any empty entry; no `--types` means all types. `--flag=value` syntax is also accepted. Unknown/duplicate flags, unexpected positional args, and missing values reject `INVALID_CLI_ARGS`. All validation (key, types, identity, icon, storage separation) happens before writes/startup changes. |
| `stop` | `--app-id <id>` (optional) | Stops only that app's helper, or legacy helper if omitted. Keeps config/startup/storage. |
| `status` | `--app-id <id>` (optional) | Read-only; reports app helper or legacy helper status. Never prints full key. |
| `uninstall` | `--app-id <id>` (optional), `--purge` (optional, no value) | Removes startup/config for that app or legacy helper; keeps receiver storage unless `--purge`. `--app-id=value` accepted; `--purge=value` rejects `INVALID_CLI_ARGS`. |

CLI output summaries:

- `install`: `Installed hypernotification helper.` then optional `app:`, `app name:`, `identity:`,
  plus `config:`, `storage:`, and `unit:` (Linux) or `startup:` (Windows/macOS).
- `stop`: `Helper service stopped.` or `Helper service is not installed.`
- `status`: `state: <state>`, optional `app:`, `app name:`, `identity:`, `key: <keySummary>`,
  `types: <list or (none)>`, `storage:`, `config: <path>` (appends `(missing)`/`(invalid)` if not
  `ok`), and `unit:`/`startup:` path.
- `uninstall`: `Uninstalled hypernotification helper.` or
  `Hypernotification helper is not installed.`, then `storage: <path> (preserved|removed)`.

CLI errors print `hypernotification helper: <message> [CODE]` to stderr, print usage for
`INVALID_CLI_ARGS`, and exit with status 1.

### Examples

```sh
# Legacy single helper (Linux/macOS shell syntax shown)
node helper/cli.js status
node helper/cli.js install --key <64-character-sender-key> --types message,build.finished
node helper/cli.js status
node helper/cli.js stop
node helper/cli.js uninstall
node helper/cli.js uninstall --purge

# Named app helper with custom identity
node helper/cli.js install --key <64-character-sender-key> \
  --app-id my-app --app-name "My App" --icon /absolute/path/to/icon.png --types message
node helper/cli.js status --app-id my-app
node helper/cli.js stop --app-id my-app
node helper/cli.js uninstall --app-id my-app --purge
```

On Windows PowerShell obtain an absolute icon path with
`(Resolve-Path .\assets\icon.png).Path`. Installation changes per-user login startup and starts
the background helper immediately; see the [Helper Guide](helper-guide.md) for platform details
and the [Troubleshooting guide](troubleshooting.md) for cleanup and common errors.
