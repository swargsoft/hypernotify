# Architecture

This page describes how `hypernotification` is put together and where its behavior lives. For
exact API rules see the [API Reference](api-reference.md); for platform behavior see the
[Helper Guide](helper-guide.md).

## High-level flow

```text
Sender process                         Receiver process
--------------                         ----------------
App event                              Subscribed sender key
   |                                      |
   v                                      v
sender.send(input)                     Hypercore replication
   |  validate + encode v1 block          |
   v                                      v
Append to sender Hypercore  <--- Hyperswarm discovery/replication --->
                                          |
                                          v
                                    Decode + validate block
                                          |
                       +------------------+------------------+
                       |                                     |
                 valid + type selected               invalid/skipped
                       |                                     |
                       v                                     v
               'notification' event                  'warning' event
                       |                                     |
                       v                                     v
              delivery ledger record                skipped ledger record
                       |
                       v
              list()/unreadCount()/markAsRead() (local read ledger)

Separate desktop helper process (optional):
  own Hypernotification receiver + own storage
      -> platform notifier (notify-send / PowerShell WinRT toast / osascript)
```

## Core modules

The public core entry is `index.js`, which exports the class from `src/hypernotification.js`.
The core is CommonJS and deliberately does not import helper code or Node-only `node:*`
built-ins, so it can also run in Bare.

| File | Responsibility |
| --- | --- |
| `index.js` | CommonJS package entry; re-exports `Hypernotification` |
| `src/constants.js` | Frozen format version, core names, size limits, priorities, list limits |
| `src/errors.js` | `HypernotificationError` class and `createError(code, message, cause)` helper |
| `src/format.js` | Key/type/notification validation, JSON encoding, block decoding, ID formatting |
| `src/state.js` | Delivery-cursor and read-state ledger record encoding/decoding |
| `src/hypernotification.js` | Instance lifecycle, Corestore/Hypercore/Hyperswarm wiring, send queue, receive loop, events and public methods |

### Core storage and data model

A sender opens a Corestore at the supplied `storage` path (or Corestore-compatible object) and
uses one named Hypercore, `hypernotification`. A receiver opens the sender's core by public key
read-only and creates two local named cores derived from that key:

- delivery ledger: `hypernotification-delivery-<key-hex>`
- read-state ledger: `hypernotification-read-<key-hex>`

Each notification is one UTF-8 JSON block with exactly the v1 fields `v`, `id`, `time`, `type`,
`title`, `body`, `data`, and `priority`. `id` is `<sender-public-key-hex>:<block-index>` and
`time` is a sender-clock UTC timestamp. Block index, not `time`, determines order.

The sender validates and encodes the notification before appending, so invalid calls append
nothing. The receiver decodes and validates every source block in index order. Malformed,
unsupported, or oversized blocks produce a `warning` event and are recorded as skipped; valid
blocks whose type is not selected are also recorded as skipped. Both cases advance the delivery
cursor so a bad block or filtered type cannot block later blocks. Valid selected blocks are
recorded in the delivery ledger and emitted as `notification`.

The read-state ledger is separate from delivery. Delivered notifications start unread; a receiver
marks one read locally with `markAsRead(id)`. Read state is never written to the sender's core or
shared with other receivers. See [delivery and read semantics](api-reference.md#delivery-cursor-read-state-and-crash-semantics)
for restart and crash behavior.

### Networking

`listen()` creates a Hyperswarm (or uses the supplied `dht` option) and joins the core's discovery
key. The sender joins as server-only and the receiver joins as both server and client. The
Corestore is replicated over each Hyperswarm connection, so a receiver can serve blocks it has to
other receivers when the original sender is offline. By default the public Hyperswarm DHT is
used; a local/private HyperDHT-compatible node can be passed through `options.dht`, and the
instance closes/destroys that node on `close()`.

Offline catch-up is therefore peer-dependent: a receiver can download missed blocks only while the
sender or another peer holding those blocks is online. The package does not run a central relay or
store notification data in the cloud.

### Lifecycle and ordering

- `ready()` opens the Corestore, notification core, and receiver ledgers. Constructor argument
  errors surface here.
- `listen()` starts discovery/replication after `ready()`. Listeners should be attached first so
  initial catch-up events are not missed.
- `send()` is serialized so concurrent calls append and resolve in call order. It works on a
  sender only and returns the stored public object without the internal `v` field.
- `close()` is idempotent, stops network activity, waits for accepted local writes and any pending
  delivery record for an emitted notification, and releases resources. Public methods reject
  `CLOSED` after close begins.

Errors are operational `HypernotificationError` values with stable `.code`; malformed remote data
is isolated as warnings rather than rejecting the receiver loop. See
[Core error and warning codes](api-reference.md#core-error-and-warning-codes).

## Desktop helper architecture

The helper is a separate, Node-only subsystem under `helper/`; the core package never loads it.
It exists so desktop popups can be delivered by a background receiver while the main app is
closed.

| File/path | Responsibility |
| --- | --- |
| `helper/index.js` | App-facing `enable`/`disable`/`status` and low-level `install`/`stop`/`uninstall` functions |
| `helper/cli.js` | Argument parsing, command dispatch, human-readable output and errors |
| `helper/config.js` | Helper config v1 validation, key/type normalization, helper/app storage separation |
| `helper/identity.js` | `appId`, `appName`, and icon path/content validation and copying rules |
| `helper/runtime.js` | Electron detection, `daemonEnv` validation, environment merge |
| `helper/service.js` | Linux systemd user service, paths, unit generation, lifecycle |
| `helper/platform/index.js` | Platform adapter selection (`linux`, `win32`, `darwin`) and unsupported-platform error |
| `helper/platform/linux.js` | Linux adapter wiring |
| `helper/notifier.js` | Linux `notify-send` notifier with argument arrays and priority urgency mapping |
| `helper/platform/win32.js` | Windows paths, `HKCU\...\Run` startup, custom AppUserModelId registry identity, PID/process handling |
| `helper/platform/win32-notify.ps1` | PowerShell 5.1 WinRT toast script |
| `helper/platform/darwin.js` | macOS paths, LaunchAgent plist, `launchctl` lifecycle, `osascript` notifier |
| `helper/daemon.js` | Long-running receiver process that loads config and forwards notifications to the platform notifier |

### Helper control and daemon flow

```text
App / CLI
   |
   +--> enable / disable / status or CLI command
          |
          v
   validated props + resolved platform paths
          |
          v
   platform adapter: config, icon, startup unit/plist/Run value, identity, daemon process
          |
          v
   helper/daemon.js --config <config.json>
          |
          v
   Hypernotification receiver (helper-owned storage, key/types from config)
          |
          notification event --> platform notifier --> native desktop popup
          warning event      --> log only; daemon keeps running
```

- The helper has its **own receiver, storage directory, delivery cursor, and read state**. It never
  shares storage with the app's receiver, so the app and helper can independently receive the same
  notification.
- `helper.enable()` validates all props and the icon before changing files or startup. If the same
  app's config, icon bytes, and daemon environment match an active helper, it is a no-op; changed
  options rewrite config and restart that helper while reusing receiver storage.
- Config files are versioned JSON (`v: 1`) with the sender key, absolute helper storage, optional
  types/appStorage/app identity. Helper and app storage paths must not overlap.
- The CLI and Node API both go through the same platform adapters. The CLI parses flags and calls
  the low-level helper functions; it does not duplicate install logic.
- Startup entries store absolute paths to the runtime executable and `helper/daemon.js`, plus the
  config path. Moving the app or `node_modules` therefore requires reinstalling or uninstalling the
  helper. See [moving/updates](helper-guide.md#startup-paths-when-your-app-moves-or-updates).
- Daemon popup failures and malformed remote blocks are logged and do not stop the receiver loop.
  On `SIGINT`/`SIGTERM` the daemon closes its receiver and waits for pending popups.
- Electron support: when `process.versions.electron` is present, the helper adds
  `ELECTRON_RUN_AS_NODE=1` only to the background daemon environment and startup entry. If the
  Electron `runAsNode` fuse is disabled, callers can pass an explicit Node `nodePath` and unpacked
  `daemonPath`.

Platform-specific paths, identity rules, registry units/plists, and verification status are
documented in the [Helper Guide](helper-guide.md) and
[Cross-Platform Setup](cross-platform-setup.md).

## Trust and security model

- Notification blocks are **plaintext** Hypercore data. Anyone who knows the sender's public key
  can discover, replicate, and read them; the package does not encrypt payloads.
- Only the holder of the sender's writable storage/secret can append blocks. The sender key is not
  a user account or strong sender-identity system, and there are no edit/delete/expiry operations,
  read receipts, delivery acknowledgements, or receiver-to-receiver messages.
- Read state is local to each receiver/helper and is not private from someone with access to that
  local storage. Anyone with the public key participates in the public DHT and exposes normal
  Hyperswarm metadata/IP participation unless a private `dht` is supplied.
- Remote block validation fails closed per block: malformed or unsupported blocks are skipped with
  a `warning` and cannot be listed, counted, or marked read. Corrupted local ledgers fail
  `ready()` instead of silently replaying or skipping history.
- Helper validation restricts app IDs/names, requires valid PNG icons, and rejects overlapping
  helper/app storage. `HYPERNOTIFICATION_HELPER_HOME` redirects helper files for testing, but does
  not isolate real per-user startup/service/registry side effects.

Current real-environment verification is summarized in the
[verification matrix](helper-guide.md#verification-matrix) and
[README](../README.md#additional-information). In particular, Linux desktop and macOS helper
flows and real packaged Electron usage are not yet verified on those real environments.
