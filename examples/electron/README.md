# Electron desktop-popup example

This example follows the `hello-pear-electron` architecture:

```text
renderer/app.js <-> window.bridge (preload.js)
                <-> electron/main.js <-> FramedStream(Bare.IPC) <-> workers/main.js (Bare, CommonJS)
```

- `workers/main.js` runs in Bare, uses `require('hypernotification')`, and owns the
  Hyperswarm/Corestore connection. It forwards `'notification'` and `'warning'` events to the
  Electron main process as JSON messages and handles `init`, `send`, `list`,
  `unreadCount`, and `markRead` requests.
- `electron/main.js` is the hello-pear-electron main-process shape. When a worker message
  has `type: 'notification'`, it displays a native desktop popup with Electron's
  `Notification` API, then also forwards the message to the renderer.
- `electron/preload.js` exposes the safe generic `window.bridge` worker-IPC methods.
- `renderer/` shows the sender form and the receiver inbox with unread count, list, and
  mark-as-read buttons.

## Try it in `hello-pear-electron`

1. Clone and install the template:

   ```sh
   git clone https://github.com/holepunchto/hello-pear-electron
   cd hello-pear-electron
   npm install
   ```

2. Add this package to the template app:

   ```sh
   npm install hypernotification
   ```

   If the package is not published to your registry, install a local clone or tarball instead
   (for example `npm install ../hypernotification`); see
   [Installation](../../docs/installation.md).

3. Replace the template worker, main process, preload, and renderer files with the
   corresponding files from this folder:

   - `workers/main.js`
   - `electron/main.js`
   - `electron/preload.js`
   - `renderer/index.html`
   - `renderer/app.js`

4. Follow the template's `pear touch` step and set `upgrade` in `package.json`, then run:

   ```sh
   npm start
   ```

5. Start one app as **sender** (leave the key blank), copy the printed sender key, and start
   a second app (or second device on the same network) as **receiver** with that key. Send
   a notification from the sender: the receiver shows a desktop popup and adds the item to
   its inbox. Closing and reopening the Electron app preserves the key, delivery cursor,
   and local read state.

The worker uses the template's persistent app storage directory for Hypernotification
data. No additional preload methods are required because the example uses the template's
generic worker IPC channel. The desktop popup needs an OS/session that supports Electron
notifications.
