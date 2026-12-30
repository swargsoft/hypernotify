# How to use hypernotification

This guide uses simple English. It shows how to install the package, send and receive
notifications, and turn desktop notifications on and off from your own app code. You do not
run helper commands by hand; your app calls one function. For the complete API, helper/CLI
reference, platform setup, and architecture, see the
[documentation index](docs/index.md).

## 1. Install

In your app folder:

```sh
npm install hypernotification
```

`npm install` does **not** start a helper and does **not** add a login startup entry. Desktop
notifications are only turned on when your app calls `helper.enable(...)`.

Requirements:

- Node.js 20 or newer for Node apps. The background helper needs Node.js 20 or newer; Electron
  apps can use Electron's bundled Node runtime when it is version 20 or newer.
- CommonJS `require()` (use `import` only if your build tool supports CommonJS interop).
- `require('hypernotification/helper')` is Node-only. Call it in your Node app or in the
  Electron main process, not in a browser page or renderer.

## 2. Sender code

A sender creates a notification feed and prints a key. Give that key to receivers.

```js
const path = require('node:path')
const Hypernotification = require('hypernotification')

async function main () {
  // Use the same folder every time so the sender key stays the same.
  const sender = new Hypernotification(path.join(__dirname, 'data', 'sender'))

  await sender.ready()
  await sender.listen()

  console.log('Sender key:', sender.key)

  await sender.send({
    type: 'message',
    title: 'Hello',
    body: 'This is a test notification',
    data: { from: 'my-app' },
    priority: 'normal'
  })

  // Keep the sender online so receivers can catch up on missed notifications.
  // Call await sender.close() when your app shuts down.
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

The repository also has a ready-to-run terminal sender: `node examples/sender.js`.

## 3. Receiver code

A receiver listens for notifications from a sender key.

```js
const path = require('node:path')
const Hypernotification = require('hypernotification')

async function main () {
  const senderKey = process.argv[2] // copy sender.key from step 2

  const receiver = new Hypernotification(path.join(__dirname, 'data', 'receiver'), {
    key: senderKey,
    // Skip this line to receive all types. Use [] to receive none.
    types: ['message']
  })

  receiver.on('notification', async (notification) => {
    console.log(notification.id, notification.type, notification.title, notification.body)
    await receiver.markAsRead(notification.id)
  })

  receiver.on('warning', (warning) => {
    console.warn('Skipped an invalid block:', warning)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('Unread count:', await receiver.unreadCount())
  console.log('Recent:', await receiver.list({ type: 'message', limit: 10 }))

  // Call await receiver.close() when your app shuts down.
}

main().catch((err) => {
  console.error(err.code, err.message)
  process.exitCode = 1
})
```

The repository also has a ready-to-run terminal receiver:
`node examples/receiver.js <sender-key>`.

## 4. Turn desktop notifications on and off

Desktop notifications use a separate background helper process. It has its own storage and
its own receiver. It does not share storage with your app.

```js
const path = require('node:path')
const helper = require('hypernotification/helper')

// Turn notifications on. Call this on every app start.
// Calling it again with the same options does not start a second helper.
await helper.enable({
  key: senderKey, // 64-character hex string from sender.key
  appId: 'my-app', // stable id for this app; use the same id every time
  appName: 'My App', // optional
  icon: path.join(__dirname, 'assets', 'icon.png'), // optional absolute PNG path
  types: ['message'] // optional; omit to receive all types
})

// Check whether notifications are on.
const status = await helper.status({ appId: 'my-app' })
console.log(status.state) // 'active', 'inactive', or 'not-installed'

// Turn notifications off. This stops the helper and removes login startup.
// The helper's stored notifications are kept unless you pass purge: true.
await helper.disable({ appId: 'my-app' })

// Remove the helper and also delete its stored notifications:
// await helper.disable({ appId: 'my-app', purge: true })
```

What happens on each call:

- `helper.enable(...)` checks the options before writing anything. It saves the config,
  starts one background helper for this `appId`, and adds login startup for it. If the helper
  is already running with the same options, it does nothing. If options changed, it updates
  the config and restarts that same helper. It keeps the helper's receiver storage, so old
  notifications are not shown again.
- `helper.disable(...)` stops the helper for that `appId` and removes its login startup and
  config. Receiver storage is kept by default. Use `purge: true` to delete it too.
- `helper.status(...)` only reads status. It never returns the full key; it returns a short
  `keySummary` (first 12 and last 4 characters).

If you call `helper.enable({ appId: 'my-app', ... })`, always use `appId: 'my-app'` for
`status` and `disable`. Different `appId` values are separate helpers and separate storages.
Omitting `appId` on `status` or `disable` only affects the old single legacy helper.

## 5. Options

### `helper.enable(props, options?)`

| Option | Required | Default | Limits and notes |
| --- | --- | --- | --- |
| `key` | Yes | — | 64 hex characters (case-insensitive). Use `sender.key` after `await sender.ready()`. |
| `appId` | Yes | — | 1–64 characters. Lowercase ASCII letters, digits, and `-`. Must start and end with a letter or digit. Rejects `default` and Windows device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`). Use the same value every time for your app. |
| `appName` | No | none (OS default popup name) | Non-empty UTF-8 text, at most 64 UTF-8 bytes. No leading/trailing spaces, control characters, line breaks, bidi characters, or Windows reserved characters `<>:"/\|?*`. No trailing dot or space. Not a Windows device name. On macOS this is shown as the notification subtitle. |
| `icon` | No | none (OS default icon) | Absolute local path to a `.png` file (not a URL, not relative). Must be a readable regular file, non-empty, valid PNG magic bytes, at most 1 MiB (1,048,576 bytes). The file is copied into the helper's own storage. On macOS the icon is stored but not shown as the notification sender icon. |
| `types` | No | all types (same as omitted) | Array of at most 128 valid type strings. Each type is 1–64 UTF-8 bytes, trimmed, with no control characters. Duplicates are removed. `[]` receives no notifications. Only notifications whose `type` is in the list are shown. |
| `appStorage` | No | none | Absolute path to your app's own storage folder. Used only for a safety check: it must not be the same as, inside, or contain the helper's storage (`HELPER_STORAGE_CONFLICT`). |

Second argument `options` (optional, advanced/test use): `env`, `paths`, `pathApi`,
`runSystemctl`, `runCommand`, `spawn`, `isProcessRunning`, `nodePath`, `daemonPath`, `uid`,
`platform`, `adapter`, `daemonEnv`, `versions`. Normal apps do not need to pass it.

### `helper.disable(props, options?)`

| Option | Required | Default | Limits and notes |
| --- | --- | --- | --- |
| `appId` | No | none (legacy helper only) | Same rules as `enable`. Pass the same `appId` you used with `enable` to turn off that app. |
| `purge` | No | `false` | Boolean. `true` deletes the helper's receiver storage as well as config and startup. |

### `helper.status(props, options?)`

| Option | Required | Default | Limits and notes |
| --- | --- | --- | --- |
| `appId` | No | none (legacy helper only) | Same rules as `enable`. Returns `state` (`active`, `inactive`, or `not-installed`), `keySummary`, `types`, `storage`, `configPath`, startup path, and identity info. Never includes the full key. |

### Notification fields for `sender.send(input)`

| Field | Required | Default | Limits |
| --- | --- | --- | --- |
| `type` | Yes | — | 1–64 UTF-8 bytes, trimmed, no control characters. Must match the receiver's `types` list when one is set. |
| `title` | Yes | — | 1–256 UTF-8 bytes, no control characters. |
| `body` | No | `''` | At most 4096 UTF-8 bytes. |
| `data` | No | `{}` | Plain JSON object, at most 2048 UTF-8 bytes encoded, depth at most 8. |
| `priority` | No | `'normal'` | One of `'low'`, `'normal'`, `'high'`. |

## 6. Electron example

Electron's main process is a Node environment, so call the helper there. In Electron,
`process.execPath` is the Electron executable, not a separate `node` program. The helper
handles this by starting the background daemon with Electron's official
`ELECTRON_RUN_AS_NODE=1` environment setting.

```js
// main.js (Electron main process)
const path = require('node:path')
const { app } = require('electron')
const Hypernotification = require('hypernotification')
const helper = require('hypernotification/helper')

let sender = null
let quitting = false

async function startNotifications () {
  const senderStorage = path.join(app.getPath('userData'), 'sender')
  sender = new Hypernotification(senderStorage)
  await sender.ready()
  await sender.listen()

  // Save sender.key the first time and reuse it on later starts.
  const senderKey = sender.key

  const result = await helper.enable({
    key: senderKey,
    appId: 'my-app',
    appName: 'My App',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    types: ['message']
  })
  console.log('Notifications:', result.state, 'changed:', result.changed)

  await sender.send({
    type: 'message',
    title: 'Hello from Electron',
    body: 'The background helper shows this popup.',
    priority: 'normal'
  })
}

app.whenReady().then(startNotifications).catch((err) => {
  console.error(err.code, err.message)
})

async function shutdown () {
  if (sender) await sender.close()
  // Optional: turn notifications off when the user disables them:
  // await helper.disable({ appId: 'my-app' })
}

app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  shutdown().finally(() => app.quit())
})
```

Electron notes and limits:

- Using the same `appId` and options on every start is safe. It does not create a second
  helper and does not show old notifications again.
- If your Electron app disables the `runAsNode` fuse, Electron ignores
  `ELECTRON_RUN_AS_NODE`, so the Electron executable cannot run the daemon. Enable that fuse,
  or pass a separate Node.js 20+ executable and an unpacked `daemon.js` path as the second
  argument:

```js
await helper.enable(
  { key: senderKey, appId: 'my-app', appName: 'My App' },
  {
    nodePath: '/usr/local/bin/node', // or C:\Program Files\nodejs\node.exe on Windows
    daemonPath: '/absolute/path/to/unpacked/node_modules/hypernotification/helper/daemon.js'
  }
)
```

- A packaged Electron app may keep `node_modules/hypernotification/helper/daemon.js` inside
  `app.asar`. Electron's Node mode can read ASAR archives per Electron docs, but this package
  has **not been tested in a packaged Electron app**. If startup fails, unpack the helper with
  your packager's `asarUnpack` setting and pass `daemonPath` as shown above.
- Electron itself is **not tested on a real Electron app** in this project. The fake-runner
  tests only check that the correct environment and startup wrappers are generated.

## 7. What works on each operating system

| Feature | Linux | Windows | macOS |
| --- | --- | --- | --- |
| Core sender/receiver (`require('hypernotification')`) | Works in Node.js 20+ | Node.js code is cross-platform; full helper flow tested on real Windows | Node.js code is cross-platform; helper not tested on a real Mac |
| Desktop popup from `helper.enable` | Implemented. **Not tested on a real Linux desktop.** WSL2 test failed because the notification service did not start. | Implemented. **Tested on real Windows and working.** | Implemented with `/usr/bin/osascript`. **Not tested on a real Mac.** |
| Login startup after logout/login | Implemented with `systemd --user`. **Not tested on a real Linux desktop.** | Implemented with `HKCU\...\Run`. **Tested on real Windows and passed.** | Implemented with a user LaunchAgent. **Not tested on a real Mac.** |
| Custom app name/icon | Passed to `notify-send` as `--app-name` and `--icon` when set. Fake-runner tests only. | **Tested on real Windows and working** (registry `DisplayName` + `IconUri`). | `appName` is shown as the notification subtitle. Custom Notification Center sender name/icon are **not possible** with `osascript`; the icon is stored but not shown. |
| Background helper from Electron | Sets `ELECTRON_RUN_AS_NODE=1` in the systemd unit. Fake-runner tests only. | Sets `ELECTRON_RUN_AS_NODE=1` in a generated PowerShell launcher. Fake-runner tests only. | Sets `ELECTRON_RUN_AS_NODE=1` in the LaunchAgent plist. Fake-runner tests only (not tested on a real Mac). |
| Packaged Electron app | Not tested. | Not tested. | Not tested. |

Linux notes: login startup assumes a desktop session with `systemd --user` and a notification
daemon that `notify-send` can reach. WSL2 is not the same as a real Linux desktop session.

macOS notes: AppleScript `display notification` only accepts body, title, subtitle, and sound.
macOS shows the sender as `osascript` or Script Editor. A custom sender name/icon would need a
separate signed app bundle and extra tooling, which this package does not include. The helper
uses modern `launchctl` commands (`bootstrap`, `bootout`, `print`). Check `man launchctl` on
your Mac before testing.

## 8. Common problems

### No popups appear, or the helper's key does not match the sender

Each sender folder has its own key. If you create a new sender folder every start, you get a
new key. Use the same sender storage folder, and pass the current `sender.key` to
`helper.enable`.

Check what the helper is using:

```js
const status = await helper.status({ appId: 'my-app' })
console.log(status.state, status.keySummary)
// keySummary looks like "0123456789ab...cdef"
// The first 12 characters must match the start of sender.key.
```

If the key changed, call `helper.enable` again with the new `sender.key`. It updates the
config and restarts the one helper. If `status.state` is `'inactive'` or `'not-installed'`,
call `helper.enable` again to turn notifications back on.

### Icon errors

`helper.enable` throws an error with code `INVALID_ICON` before writing any files or changing
startup. Messages include the path:

- `icon file not found: ...` — check the path is correct and absolute.
- `icon file is not a valid PNG image: ...` — the file must really be a PNG.
- `icon file is empty: ...` or `icon file exceeds 1048576 bytes: ...`
- `icon must be an absolute path: ...` — pass a full path, not `./icon.png`.
- `icon must be a .png file: ...` — the path must end in `.png`.

### Invalid app id or app name

- `INVALID_APP_ID`: `appId` must be 1–64 characters of lowercase letters, numbers, and `-`,
  starting and ending with a letter or number. It cannot be `default` or a reserved Windows
  device name.
- `INVALID_APP_NAME`: `appName` is empty, too long (over 64 UTF-8 bytes), has leading or
  trailing spaces, or contains characters not allowed in Windows names or control/bidi
  characters.

### Storage conflict

If your app passes `appStorage`, the helper checks it does not overlap the helper's own
storage folder. An error with code `HELPER_STORAGE_CONFLICT` means the two paths are equal or
one is inside the other. Use separate folders.

### A key was rejected

`enable` throws `INVALID_HELPER_CONFIG` if `key` is missing or is not 64 hex characters. Get
the key from `sender.key` after `await sender.ready()`. Do not use the sender storage path as
the key.

### Old notifications pop up again

Each helper has its own receiver storage. Reusing the same `appId` keeps that storage and its
delivery position, so old notifications are not shown again. Only use `disable({ appId,
purge: true })` when you want to delete stored notifications. A brand new `appId` starts with
empty storage, so it may catch up and show recent notifications from that sender once.

### Nothing on WSL2 or Linux

The real Linux desktop popup and login startup have not been tested in this project. A WSL2
test failed because the notification service did not start. Test on a real Linux desktop
session with a working notification service (for example, `notify-send` works in a terminal).

### macOS popup or sender name looks wrong

macOS may ask permission for Script Editor/osascript notifications the first time. Check
System Settings → Notifications. The popup sender is `osascript` or Script Editor; this
cannot be changed to your app name or icon with the built-in AppleScript method. `appName`
appears as the subtitle instead.

### Electron helper fails to start

If the app disables Electron's `runAsNode` fuse, Electron ignores `ELECTRON_RUN_AS_NODE`.
Either keep that fuse enabled, or pass a real Node.js 20+ path as `nodePath` and an unpacked
`daemon.js` path as `daemonPath` in the second argument to `helper.enable`.

### Windows startup command is too long

Windows `Run` entries have a 260-character limit. Very long paths throw
`STARTUP_COMMAND_TOO_LONG` instead of writing a broken startup entry. Move the app to a
shorter path, or use the low-level `nodePath` / `daemonPath` options.

### A notification was sent while the helper or sender was offline

Receivers only catch up when the sender, or another peer with the missing blocks, is online.
Keep the sender online long enough for the helper to connect, then try again.
