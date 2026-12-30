# Quick Start

This walkthrough runs the package from a cloned checkout. For OS-specific shell commands see
[Cross-Platform Setup and Testing](cross-platform-setup.md).

## 1. Clone, install, and verify

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
```

The test suite uses temporary storage and a local loopback HyperDHT test network. It does not
show real desktop popups or write startup entries.

## 2. Run the terminal sender and receiver

In terminal 1:

```sh
node examples/sender.js
```

The sender prints a 64-character `Sender key: ...`, then sends a `message` notification for every
non-empty line you type.

In terminal 2, copy the sender key and start a receiver:

```sh
node examples/receiver.js <sender-key>
```

To receive only selected types, pass them as separate or comma-separated arguments:

```sh
node examples/receiver.js <sender-key> message build.finished
node examples/receiver.js <sender-key> message,build.finished
```

Type a message in terminal 1 and press Enter. Terminal 2 prints the notification. Stop either
example with `Ctrl+C`.

By default the examples store data in `./hypernotification-data/sender` and
`./hypernotification-data/receiver/<first-12-key-chars>`. Set `HYPERNOTIFICATION_STORAGE` to use a
different directory:

```sh
HYPERNOTIFICATION_STORAGE=/tmp/hn-sender node examples/sender.js
```

The examples use the public Hyperswarm DHT. Reusing the same storage keeps the sender key and
history and the receiver delivery cursor/read state. Missed notifications catch up only while the
sender or another peer holding those blocks is online.

## 3. Use the core API in your app

Install the package in your app folder (`npm install hypernotification` or a local path/tarball as
described in [Installation](installation.md)).

`sender.js`:

```js
const Hypernotification = require('hypernotification')

async function main () {
  const sender = new Hypernotification('./data/sender')

  await sender.ready()
  await sender.listen()
  console.log('Sender key:', sender.key)

  const notification = await sender.send({
    type: 'message',
    title: 'Hello',
    body: 'This is a test notification',
    data: { from: 'my-app' },
    priority: 'normal'
  })
  console.log('Sent:', notification.id)

  // Keep the process online while receivers need to catch up.
  // await sender.close() on shutdown.
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

`receiver.js`:

```js
const Hypernotification = require('hypernotification')

async function main () {
  const receiver = new Hypernotification('./data/receiver', {
    key: process.argv[2],          // copy sender.key printed above
    types: ['message']             // omit for all types; [] receives none
  })

  receiver.on('notification', async (notification) => {
    console.log(notification.id, notification.type, notification.title, notification.body)
    // Delivered notifications are unread until marked locally:
    // await receiver.markAsRead(notification.id)
  })

  receiver.on('warning', (warning) => {
    console.warn('Skipped invalid block:', warning)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('Unread:', await receiver.unreadCount())
  console.log('Recent:', await receiver.list({ type: 'message', limit: 10 }))
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

Run the sender with Node, copy the printed key, and run the receiver with that key as
`process.argv[2]`. Both processes must remain alive long enough to connect; a receiver can also
serve blocks it already has to other receivers.

## 4. Turn on desktop notifications from your app

The helper is a separate background receiver with its own storage and login startup. It is
Node-only, so call it from a Node app or Electron main process, not a browser renderer.

```js
const path = require('node:path')
const helper = require('hypernotification/helper')

async function main () {
  const senderKey = process.argv[2] // 64-character sender.key

  const result = await helper.enable({
    key: senderKey,
    appId: 'my-app',
    appName: 'My App',
    icon: path.resolve(__dirname, 'assets', 'icon.png'), // optional absolute PNG
    types: ['message']
  })

  console.log(result.state, result.changed) // 'active', true/false

  const status = await helper.status({ appId: 'my-app' })
  console.log(status.state, status.keySummary)

  // Stop and remove config/startup; stored notifications are kept.
  await helper.disable({ appId: 'my-app' })
  // Delete stored notifications too:
  // await helper.disable({ appId: 'my-app', purge: true })
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

`enable` validates everything (including the icon file) before writing config/startup. Calling it
again with the same options is a no-op (`changed: false`). Calling it with changed options updates
and restarts that app's helper while keeping its receiver storage, so old notifications are not
replayed. `disable` removes startup/config but keeps receiver storage unless `purge: true`.

> **Real OS changes:** helper installation creates a per-user login startup entry and starts the
> daemon. Only run it when you want that. Platform behavior and verification status are in the
> [Helper Guide](helper-guide.md).

## 5. Clean up

- Stop terminal examples with `Ctrl+C`.
- Remove helper setup with `helper.disable({ appId })` or the CLI `uninstall [--app-id <id>]`
  (add `--purge` to delete stored receiver data).
- Delete any local data folders you created for testing (for example `./data`,
  `./hypernotification-data`).

## Next steps

- [API Reference](api-reference.md)
- [Helper Guide](helper-guide.md)
- [Integration Guide](integration-guide.md)
- [Troubleshooting and FAQ](troubleshooting.md)
