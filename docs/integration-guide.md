# Integration Guide

`hypernotification` does not know what happens inside your application. Your app emits events and
routes them to `sender.send(...)`; receivers handle `'notification'`/`'warning'` events and decide
whether to show a popup, add to an in-app inbox, update an unread badge, or trigger domain logic.

```text
Your app event
    |
    v
Your event router / notification service
    |  map to { type, title, body, data, priority }
    v
Hypernotification sender.send(...)
    |  validates, assigns id/time, appends one Hypercore block
    v
Hyperswarm + Hypercore replication
    |
    v
Receiver 'notification' event
    |
    +--> in-app inbox / badge / domain logic
    +--> desktop helper popup (separate receiver/storage)
    +--> Electron Notification or renderer bridge
```

## Node.js applications

### Dependencies and storage

```js
const path = require('node:path')
const Hypernotification = require('hypernotification')
const helper = require('hypernotification/helper')
```

Use persistent, separate storage folders for sender, receiver, and the helper:

- Sender storage: keep it stable; its key identifies the notification feed. Back it up or keep it
  on durable storage if the key must remain stable. Do not expose its writable storage/secret to
  receivers.
- Receiver storage: keep it stable to preserve downloaded blocks, delivery cursor, and read state.
  Use a separate folder per receiver subscription/key if you subscribe to multiple senders.
- Helper storage: managed by the helper under the OS paths in the
  [Helper Guide](helper-guide.md#platform-paths-and-behavior). Never point the app receiver or
  `appStorage` at the helper's storage folder; pass `appStorage` to `enable`/`install` to get an
  explicit overlap check.

### Sender as a service/event publisher

```js
const sender = new Hypernotification(path.join(appDataDir, 'sender'))

await sender.ready()
await sender.listen()
console.log('share this key with receivers:', sender.key)

async function publishBuildFinished (branch, ok) {
  try {
    await sender.send({
      type: 'build.finished',
      title: ok ? 'Build finished' : 'Build failed',
      body: ok ? 'All checks passed.' : 'See logs for details.',
      data: { branch, ok },
      priority: ok ? 'normal' : 'high'
    })
  } catch (err) {
    console.error(err.code, err.message) // e.g. INVALID_NOTIFICATION
  }
}
```

- Keep the sender process online while receivers need to catch up. Calling `send()` without
  `listen()` appends locally but does not make the block reachable over the network.
- `send()` validates strictly; unknown fields, caller-supplied `id`/`time`, oversized data, or
  invalid types reject `INVALID_NOTIFICATION` and append nothing.
- `send()` is serialized in call order across concurrent calls.
- The sender does not emit its own sent notifications or know whether receivers read them.

### Receiver routing and inbox

```js
const receiver = new Hypernotification(path.join(appDataDir, 'receiver-main'), {
  key: senderKey,
  types: ['build.finished', 'message'] // omit to receive every type
})

receiver.on('notification', async (notification) => {
  // notification = { id, time, type, title, body, data, priority }
  routeToUi(notification)

  // Read state is local and optional:
  // await receiver.markAsRead(notification.id)
})

receiver.on('warning', (warning) => {
  console.warn('Skipped source block', warning.index, warning.code, warning.message)
})

await receiver.ready()
await receiver.listen()

const unread = await receiver.unreadCount()
const recent = await receiver.list({ type: 'build.finished', limit: 20 })
```

- Attach listeners before `listen()` so catch-up notifications emitted right after discovery are
  not missed.
- Delivered notifications are unread by default. `markAsRead(id)` only works for IDs already
  delivered to this receiver (`NOTIFICATION_NOT_FOUND` otherwise) and is idempotent.
- `list()` returns newest-first fresh copies with `read` booleans; default limit 50, max 500.
- Type filters are applied when each block is processed. If you later need a wider filter, use
  fresh receiver storage to replay history; existing cursor state records filtered blocks as
  skipped.
- A receiver can serve blocks it already has to other receivers even if the original sender is
  offline.

### Multiple senders and app instances

Each sender storage folder has a distinct key. To receive from multiple senders, create separate
receiver instances (usually separate storage folders) with their own `key` and optional `types`.
For the desktop helper, each app uses a stable `appId`; use separate `appId` values for separate
independent feeds/helpers. Omitting `appId` uses the legacy single helper.

### Desktop helper in a Node app

```js
const helper = require('hypernotification/helper')

// Call on app startup. Safe to repeat: unchanged options are a no-op.
const result = await helper.enable({
  key: senderKey,
  appId: 'my-app',
  appName: 'My App',
  icon: path.join(appDataDir, 'assets', 'icon.png'), // absolute .png, <= 1 MiB
  types: ['message'],
  appStorage: path.join(appDataDir, 'receiver-main')
})

if (result.changed) console.log('Helper installed/updated')
const status = await helper.status({ appId: 'my-app' })
console.log(status.state, status.keySummary)
```

- `enable` validates before writes, starts one background receiver with login startup, and keeps
  receiver storage across updates so old notifications do not pop again.
- The helper has its own receiver/storage/cursor/read state; it does not share read state with your
  app receiver. Both may receive the same notification independently.
- Call `helper.disable({ appId: 'my-app' })` from an uninstall/disable flow; add `purge: true` only
  if you also want to delete helper receiver storage.
- `require('hypernotification/helper')` is Node-only and has no import side effects.

## Frontend/browser applications

The package is not a browser library:

- `require('hypernotification')` is CommonJS targeting Node/Bare and uses Corestore/Hypercore/
  Hyperswarm, not browser APIs.
- `require('hypernotification/helper')` uses `node:*` modules and is Node-only.

Integrate a browser frontend by bridging from a Node/Electron/Bare process:

1. **Electron renderer via preload/IPC:** follow the existing
   [Electron example](../examples/electron/README.md). It exposes generic worker IPC methods on
   `window.bridge`; the renderer starts the worker, sends `init`/`send`/`list`/`unreadCount`/
   `markRead` requests, and receives forwarded `notification`/`warning` messages.
2. **Web frontend via your backend:** run the `Hypernotification` receiver in your Node backend,
   keep an in-memory or database inbox fed by `'notification'` events, and push updates to the
   browser over your own HTTP/WebSocket/SSE transport. The package does not provide an HTTP server.
3. **Do not expose helper commands to untrusted renderers.** Call `helper.enable`/`disable` from
   the trusted Node/Electron main process or an IPC handler you control.

Because core read state is local to the process using the receiver storage, decide whether read
state lives in your app receiver (`markAsRead`), in your frontend/backend UI model, or both.

## Electron

### In-app desktop popup example (Bare worker + Electron main)

[`examples/electron/`](../examples/electron/README.md) follows the `hello-pear-electron`
architecture:

```text
renderer/app.js <-> window.bridge (preload.js)
                <-> electron/main.js <-> FramedStream(Bare.IPC) <-> workers/main.js (Bare, CommonJS)
```

- `workers/main.js` runs in Bare, uses `require('hypernotification')`, owns the
  Hyperswarm/Corestore connection, forwards `'notification'`/`'warning'` as JSON messages, and
  handles `init`, `send`, `list`, `unreadCount`, and `markRead`.
- `electron/main.js` shows a native popup with Electron's `Notification` API when a worker message
  is a notification, then forwards it to the renderer.
- `renderer/` provides sender/receiver UI, unread count, list, and mark-as-read actions.

The example requires a template such as `hello-pear-electron`; follow the steps in its README.

### Background helper while the app is closed (Electron main process)

Call `require('hypernotification/helper')` from the Electron **main process** (Node), not from the
renderer or Bare worker. When `process.versions.electron` is present, the helper adds
`ELECTRON_RUN_AS_NODE=1` only to the background daemon startup entry/environment, so the daemon
uses the Electron executable as a Node runtime. The Electron app process itself is not changed.

```js
// Electron main process
const path = require('node:path')
const { app } = require('electron')
const Hypernotification = require('hypernotification')
const helper = require('hypernotification/helper')

let sender = null

async function startNotifications () {
  sender = new Hypernotification(path.join(app.getPath('userData'), 'sender'))
  await sender.ready()
  await sender.listen()

  const result = await helper.enable({
    key: sender.key,
    appId: 'my-app',
    appName: 'My App',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    types: ['message']
  })
  console.log('Notifications:', result.state, 'changed:', result.changed)
}

app.whenReady().then(startNotifications).catch((err) => {
  console.error(err.code, err.message)
})
```

Limits and caveats:

- If your app disables Electron's `runAsNode` fuse, Electron ignores `ELECTRON_RUN_AS_NODE`; the
  daemon will not start through the Electron executable. Keep the fuse enabled, or pass a real
  Node 20+ executable and unpacked `daemon.js` path as `nodePath`/`daemonPath` in the second
  argument to `helper.enable`:

```js
await helper.enable(
  { key: senderKey, appId: 'my-app', appName: 'My App' },
  {
    nodePath: '/usr/local/bin/node', // e.g. C:\Program Files\nodejs\node.exe on Windows
    daemonPath: '/absolute/path/to/unpacked/node_modules/hypernotification/helper/daemon.js'
  }
)
```

- A packaged Electron app may keep `daemon.js` inside `app.asar`. Electron's Node mode can read
  ASAR archives according to Electron docs, but this package has **not been tested in a packaged
  Electron app**. If startup fails, unpack the helper with your packager's `asarUnpack` setting
  and pass `daemonPath` as shown above.
- The Electron runtime flow is covered by fake-runner tests on the Linux host only; it has not
  been tested in a real Electron app. Reinstall/`enable` after moving the app or updating paths.
- Closing the app does not remove the helper startup entry; call `helper.disable` in your
  uninstall/disable flow if desired.

## Bare and hello-pear-electron workers

The core package `require('hypernotification')` works in Bare: runtime source files are CommonJS
and use no `node:*` built-ins. `examples/electron/workers/main.js` is a CommonJS Bare worker that
imports the package directly and uses the same sender/receiver/read APIs as Node.

`require('hypernotification/helper')` is **Node-only** and must not be loaded in Bare. Keep core
networking in the Bare worker and call the helper from a Node/Electron main process if you need
background desktop popups.

## Integrating with another existing app

1. **Choose event types** (for example `message`, `subscription.changed`, `job.finished`). Types
   must be 1–64 UTF-8 bytes, trimmed, with no control characters.
2. **Create one sender** for a feed and persist its storage folder. Expose its public key
   (`sender.key`) to receiver apps/users through your normal configuration/onboarding.
3. **Route app events** to a small notification service that maps them to valid `send` fields and
   handles validation errors (`INVALID_NOTIFICATION`) without crashing the app.
4. **Create a receiver** in the app (or in your backend/helper) with that key and optional `types`.
   Handle `'notification'` for delivery and `'warning'` for skipped malformed blocks.
5. **Persist UI read state** as needed using local `markAsRead`, `unreadCount`, and `list` (or
   your own database if the frontend/backend needs shared read state).
6. **Choose popup delivery:** either use the [desktop helper](helper-guide.md) (background
   receiver with login startup and native popups) or show popups while the app is running using
   the Electron example/OS APIs.
7. **Plan for offline catch-up:** a receiver can only download missed blocks while the sender or
   another peer holding those blocks is online. Ensure the sender runs long enough or keep a peer
   with a copy available.

See [API Reference](api-reference.md), [Helper Guide](helper-guide.md), and
[Troubleshooting](troubleshooting.md) for exact rules and errors.
