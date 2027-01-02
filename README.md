# @swargsoft/hypernotify

Peer-to-peer notifications for Pears-stack apps. A sender owns a signed append-only Hypercore log; receivers subscribe with the sender's public key and get live notifications or catch up when peers reconnect — no central server, no push vendor.

- **P2P delivery** — peers discover each other over Hyperswarm and replicate notification blocks directly.
- **Signed append-only log** — every notification is one Hypercore block in a versioned v1 format (`type`, `title`, `body`, `data`, `priority`, package-generated `id` and `time`).
- **Offline catch-up** — receivers keep a local delivery cursor and read state. Missed notifications are delivered when the sender or another peer with the blocks is online.
- **Type filters** — receivers can subscribe to specific notification types.
- **Desktop helper** — optional Node helper runs as a background receiver (own storage) and shows native desktop popups on Linux, Windows, and macOS.
- **Embeddable** — works as a CommonJS package in Node.js and Bare.

## Install

```sh
npm install @swargsoft/hypernotify
```

Requires Node.js >= 20 (or Bare runtime for embedding the core module).

## How it works

```
Sender (writable Hypercore)                 Receiver (read-only by key)
───────────────────────────                 ───────────────────────────
HyperNotify('./sender')
  send({ type, title, ... })  ──append──>   Hypercore log
                                               ↑
                                   Hyperswarm replication (encrypted)
                                               ↓
                                            HyperNotify('./receiver', { key })
                                              emits 'notification'
                                              tracks delivery + read state
```

The sender shares its 64-character hex public key (`sender.key`). Receivers open that key read-only, join the swarm topic derived from the core discovery key, and validate every block before emitting it.

## Usage

### Sender

```js
const HyperNotify = require('@swargsoft/hypernotify')

const sender = new HyperNotify('./data/sender')
await sender.ready()
await sender.listen()

console.log('Share this key:', sender.key)

await sender.send({
  type: 'build.finished',
  title: 'Build finished',
  body: 'All checks passed.',
  data: { branch: 'main' },
  priority: 'high' // low | normal | high
})

// Keep process online so receivers can replicate.
// await sender.close()
```

### Receiver

```js
const HyperNotify = require('@swargsoft/hypernotify')

const receiver = new HyperNotify('./data/receiver', {
  key: '<64-char-sender-key>',
  types: ['build.finished'] // optional; omit for all types, [] for none
})

receiver.on('notification', async (notification) => {
  console.log(notification.id, notification.type, notification.title)
  await receiver.markAsRead(notification.id)
})

receiver.on('warning', (warning) => {
  console.warn('Skipped invalid block:', warning.index, warning.code)
})

await receiver.ready()
await receiver.listen()

console.log('Unread:', await receiver.unreadCount())
console.log('Recent:', await receiver.list({ limit: 10 }))
```

### Desktop helper (Node)

Run a background receiver with native OS popups. The helper uses its own storage and can keep running after the app exits.

```js
const helper = require('@swargsoft/hypernotify/helper')

await helper.enable({
  key: sender.key,                 // 64-char hex sender key
  appId: 'my-app',                 // stable lowercase id
  appName: 'My App',               // optional display name
  icon: '/absolute/path/icon.png', // optional absolute PNG (<= 1 MiB)
  types: ['message']               // optional
})

const status = await helper.status({ appId: 'my-app' })
console.log(status)

await helper.disable({ appId: 'my-app' })
```

CLI (from a checkout):

```sh
node helper/cli.js install --key <sender-key> --app-id my-app --app-name "My App"
node helper/cli.js status --app-id my-app
node helper/cli.js stop --app-id my-app
node helper/cli.js uninstall --app-id my-app
```

## API reference

### `new HyperNotify(storage, [options])`

Creates a sender or receiver.

| Argument | Type | Description |
|---|---|---|
| `storage` | `string \| object` | Storage path or Corestore-compatible storage. |
| `options.key` | `string \| Uint8Array(32)` | Sender public key. Omit to create a sender. |
| `options.types` | `string[]` | Receiver-only type filter. Omit for all types; `[]` receives none. |
| `options.dht` | `object` | Optional HyperDHT-compatible node (advanced/testing). |

#### Properties / methods

| API | Description |
|---|---|
| `await notify.ready()` | Opens storage/cores and restores local state. |
| `await notify.listen()` | Joins Hyperswarm and starts replication/delivery. |
| `await notify.send(input)` | Sender-only. Appends a validated notification block. Returns the stored notification. |
| `await notify.list([options])` | Lists delivered notifications (`limit`, `before`, `type`, `unreadOnly`). |
| `await notify.unreadCount([options])` | Counts delivered unread notifications (`type` filter supported). |
| `await notify.markAsRead(id)` | Marks a delivered notification as read. Returns `true`/`false`. |
| `await notify.markAllAsRead([options])` | Marks delivered notifications as read (`type` filter supported). |
| `await notify.close()` | Stops swarm/resources and closes storage. |
| `notify.key` | 64-char hex public key for this notification feed. |

#### Events

| Event | Payload | Description |
|---|---|---|
| `notification` | notification object | Emitted when a valid receiver notification is delivered. |
| `warning` | `{ index, code, message, err? }` | Emitted when a remote block is invalid/malformed and skipped. |

### Notification object

```js
{
  id: '<64-char-key>:<block-index>',
  time: '2026-01-01T00:00:00.000Z',
  type: 'message',
  title: 'Hello',
  body: 'world',
  data: { any: 'json' },
  priority: 'normal'
}
```

### Helper API

`require('@swargsoft/hypernotify/helper')` (Node-only):

| Method | Description |
|---|---|
| `enable(options)` | Install/start/login-register a per-app helper receiver. |
| `disable(options)` | Stop helper and remove startup registration (`purge: true` removes data). |
| `status(options)` | Return helper state/config details. |
| `install/uninstall/start/stop` | Lower-level service controls. |

`enable(options)` accepts `key`, `appId`, optional `appName`, `icon`, `types`, and `appStorage`.

## Project structure

```text
.
├── HyperNotify.js        # Main class export
├── index.js              # Public package entry
├── src/                  # Core notification implementation
├── helper/               # Node desktop helper (CLI + service + platform adapters)
├── tests/                # Brittle tests
└── README.md
```

## Notes

- Sender and receiver must use **different storage paths**.
- A receiver can only catch up while the sender or another peer holding missing blocks is online.
- The helper is Node-only; the core receiver/sender API can be embedded in Bare.
- Native desktop popup support is platform-specific (Linux/Windows/macOS adapters). Real OS verification status is tracked in `plan.md`.

## License

MIT © SwargSoft
