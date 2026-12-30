# Testing Guide

There are two separate testing goals:

1. **Verify the package itself** with the repository test suite.
2. **Verify your own application integration** with the package and, if used, the desktop helper.

Do not confuse passing fake-runner tests on one host with proof of real desktop popup/login
startup behavior on another OS.

## 1. Package test suite

Run from the repository checkout:

```sh
npm ci
npm test
```

`npm test` runs `brittle-node test/*.test.js`.

### What the package tests cover

| Test file | Focus |
| --- | --- |
| `test/module.test.js` | CommonJS loading/export map, self-reference, no ESM or `node:*` in core source |
| `test/format.test.js` | Notification encoding/decoding, v1 fields, size/data limits, malformed blocks |
| `test/validation.test.js` | Invalid storage/key/types/options, send misuse, list options, concurrent send order |
| `test/send-receive.test.js` | Live sender/receiver delivery and events |
| `test/type-filter.test.js` | Receiver type filtering and skipped/filtered cursor behavior |
| `test/offline-catchup.test.js` | Catch-up after receiver downtime/Sender online |
| `test/several-receivers.test.js` | Multiple receivers and peer-copy behavior |
| `test/restart.test.js` | Persistent sender/receiver restart behavior |
| `test/read-state.test.js` | Unread count, list paging/filter/fresh copies, `markAsRead`, restart persistence, independent receivers |
| `test/malformed-remote.test.js` | Malformed remote blocks reported as `warning`, cursor advances |
| `test/shutdown.test.js` | Idempotent clean shutdown, no events after close, `CLOSED` errors |
| `test/helper-config.test.js` | Helper config v1 validation, path/storage separation, platform paths |
| `test/helper-identity.test.js` | App ID/app name/icon validation, error messages |
| `test/helper-notifier.test.js` | Linux `notify-send` args/urgency/fallback/identity args and failures |
| `test/helper-service.test.js` | Linux systemd paths/unit/install/stop/status/uninstall/CLI, rollback, storage preservation |
| `test/helper-platform.test.js` | Platform adapter selection, unsupported platform, shared config, daemon adapter notifier, core/helper separation |
| `test/helper-daemon.test.js` | Helper receiver catch-up/live popups, restart no-replay, type filter, popup failure isolation |
| `test/helper-windows.test.js` | Windows adapter paths/startup/identity/fallback/status/stop/uninstall via fake runners |
| `test/helper-macos.test.js` | macOS adapter paths/plist/launchctl/osascript/identity/cleanup via fake runners |
| `test/helper-simple-api.test.js` | `helper.enable`/`disable`/`status`, idempotency, changed options, validation, Electron env, CLI |

Test behavior:

- Uses **brittle** with isolated temporary storage directories.
- Uses a **local loopback HyperDHT testnet** (`test/helpers/testnet.js`); it does not depend on the
  public network.
- Helper tests use fake notifiers and fake `systemctl`/`reg.exe`/`taskkill.exe`/`powershell.exe`/
  `launchctl`/`osascript` runners. They do not show real popups, read/write the real registry,
  install real services/LaunchAgents, or change real login startup.
- Core runtime files (`index.js`, `src/`) are checked to remain CommonJS without `node:*`
  built-ins; keeping them free of helper imports is a documented design constraint.
- The suite runs on Linux and is designed to be platform-aware for Windows path/permission
  handling, but native OS CI is not added yet.

### What package tests do not prove

- Real desktop popups on Linux or macOS (Windows popup is verified by real Windows testing).
- Real login startup on Linux or macOS (Windows login startup is verified on real Windows).
- Packaged Electron apps or the real Electron `ELECTRON_RUN_AS_NODE` runtime flow.
- Public Hyperswarm DHT connectivity/firewalls in your network.
- Your app's own UI, event routing, storage lifecycle, or installer/updater behavior.

## 2. Testing your own application integration

### Basic app verification checklist

Use isolated test folders, not your production sender/receiver storage:

1. Create a sender with a fresh storage folder; `await sender.ready(); await sender.listen()`.
2. Print/copy `sender.key`; keep the sender process online.
3. Create a receiver with a fresh storage folder and the sender's `key`. Attach listeners before
   `listen()`.
4. Send notifications with each type/priority/body/data shape your app uses; verify `notification`
   events and returned objects.
5. Verify `unreadCount()`, `list({ type, limit })`, `markAsRead(id)` idempotency, and `list().read`.
6. Stop/close cleanly and reopen with the same storage/key: previously delivered notifications must
   not be re-emitted and read state must persist.
7. Stop the receiver, send more notifications on the online sender, then reopen the receiver:
   missed matching notifications should catch up; filtered-out/skipped blocks should not appear.
8. Test invalid inputs/options and confirm stable error codes (see
   [API Reference](api-reference.md#core-error-and-warning-codes)).
9. If you use multiple senders/appIds, verify their storage and behavior stay isolated.

### Minimal integration test pattern

This is a normal Node script pattern using the public API. Run it from a project where
`hypernotification` is installed; it uses the default public DHT unless you pass a local test DHT
through `options.dht`. Use temporary folders and clean them up.

```js
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert')
const Hypernotification = require('hypernotification')

async function waitFor (predicate, timeoutMs = 30000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function main () {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hn-app-test-'))
  const sender = new Hypernotification(path.join(root, 'sender'))
  let receiver = null
  let secondReceiver = null

  try {
    await sender.ready()
    await sender.listen()

    const sent = []
    receiver = new Hypernotification(path.join(root, 'receiver'), {
      key: sender.key,
      types: ['message']
    })
    const received = []
    receiver.on('notification', (n) => received.push(n))
    await receiver.ready()
    await receiver.listen()

    sent.push(await sender.send({ type: 'message', title: 'One', body: 'First' }))
    sent.push(await sender.send({ type: 'other', title: 'Ignored', body: 'Filtered' }))
    sent.push(await sender.send({ type: 'message', title: 'Two', body: 'Second' }))

    await waitFor(() => received.length === 2)
    assert.deepStrictEqual(received.map((n) => n.title), ['One', 'Two'])
    assert.strictEqual(await receiver.unreadCount(), 2)

    const list = await receiver.list({ type: 'message', limit: 10 })
    assert.strictEqual(list.length, 2)
    assert.strictEqual(list[0].title, 'Two')
    assert.strictEqual(list[0].read, false)

    await receiver.markAsRead(sent[0].id)
    await receiver.markAsRead(sent[0].id)
    assert.strictEqual(await receiver.unreadCount(), 1)

    // Clean restart: no replay, read state persists.
    await receiver.close()
    receiver = new Hypernotification(path.join(root, 'receiver'), {
      key: sender.key,
      types: ['message']
    })
    const replayed = []
    receiver.on('notification', (n) => replayed.push(n))
    await receiver.ready()
    await receiver.listen()
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.strictEqual(replayed.length, 0)
    assert.strictEqual(await receiver.unreadCount(), 1)

    // Independent receiver has its own read state.
    secondReceiver = new Hypernotification(path.join(root, 'receiver-2'), {
      key: sender.key,
      types: ['message']
    })
    const secondReceived = []
    secondReceiver.on('notification', (n) => secondReceived.push(n))
    await secondReceiver.ready()
    await secondReceiver.listen()
    await waitFor(() => secondReceived.length === 2)
    assert.strictEqual(await secondReceiver.unreadCount(), 2)

    console.log('Integration test passed')
  } finally {
    if (secondReceiver) await secondReceiver.close().catch(() => {})
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await fs.rm(root, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
```

For faster/offline tests inside this repository, tests create a local loopback HyperDHT testnet
and pass a node via the `dht` option. If you consume the package without `hyperdht`, you can still
test against the public DHT or provide your own compatible DHT node.

### Testing the desktop helper safely

Calling `enable`/`install` is a real system change: it writes per-user startup config and starts a
background daemon. For your app integration test:

1. Prefer a dedicated test appId (for example `my-app-test`) and test sender key/storage.
2. Start a sender with a stable test storage folder so its key does not change between retries.
3. From your app/test, call `helper.enable({ key, appId: 'my-app-test', types: [...] })`.
4. Check `helper.status({ appId: 'my-app-test' })` reports `state: 'active'` and a matching
   `keySummary`/types/storage.
5. Send a test notification; confirm popup behavior on a supported real desktop session.
6. Call `helper.disable({ appId: 'my-app-test', purge: true })` in cleanup and confirm
   `status` reports `not-installed` and config/storage are gone.
7. On Windows also verify/read the per-app `Run`/registry values if testing custom identity; on
   macOS check LaunchAgent state; on Linux check the user unit. See commands in
   [Cross-Platform Setup](cross-platform-setup.md#desktop-helper-setup-per-os).

Important caveats:

- `HYPERNOTIFICATION_HELPER_HOME` only redirects file paths (and on Linux the path under which
  files are written). It does **not** make install safe from OS side effects: Linux still calls
  `systemctl --user`, Windows still writes real `HKCU` Run/registry values and starts the daemon,
  and macOS still calls `launchctl bootstrap`. Do not treat it as full isolation.
- `appStorage` is a safety check for overlapping storage folders, not an isolation boundary.
- Package unit tests use injected fake adapters/runners (`runSystemctl`, `runCommand`, `spawn`,
  `isProcessRunning`, `adapter`, etc.) through the optional second argument. Those overrides are
  advanced/test-only; normal app code should not depend on them.
- Never point helper storage at your app's receiver storage; use `appStorage` to catch conflicts
  with `HELPER_STORAGE_CONFLICT`.
- Popup failures (`NOTIFY_FAILED`) and malformed blocks are logged and do not stop the helper
  daemon; verify logs or run the daemon manually with `node helper/daemon.js --config <path>` when
  debugging.
- Packaged Electron apps and the real Electron daemon startup flow are untested; include a manual
  test on your target OS and packaging format before shipping.

### Manual platform checklists

**Windows**

- Run `npm test` and `node helper/cli.js help`.
- Do a real popup test on a Windows desktop (sender + helper with matching sender key).
- Test sign-out/sign-in login startup if you depend on it.
- If using `appName`/`icon`, verify the toast shows the custom identity; check per-app registry
  keys and test two appIds for isolation.
- Verify `uninstall` removes only the intended app's startup/identity/config and keeps storage
  unless `purge`.

**Linux (real desktop session)**

- Confirm `notify-send` works manually in the desktop session.
- Confirm `systemctl --user` is available and a notification daemon is running.
- Test popup, stop/uninstall, and login startup. WSL2 is not a substitute for a real desktop
  session; real Linux desktop behavior is not verified in this repository.

**macOS**

- Check `man launchctl` for `bootstrap`/`bootout`/`print` support.
- Test `/usr/bin/osascript -e 'display notification ...'` and grant notification permission if
  prompted.
- Verify LaunchAgent load/status and logout/login startup.
- Remember sender name/icon in Notification Center cannot be customized with `osascript`;
  `appName` is the subtitle and `icon` is not displayed.

## 3. Test/build command summary

| Command | Purpose |
| --- | --- |
| `npm ci` / `npm install` | Install dependencies; no build, helper install, or startup changes |
| `npm test` | Run package test suite (local testnet + fake OS runners) |
| `node helper/cli.js help` | Verify CLI is available and print usage |
| `node examples/sender.js` / `node examples/receiver.js <key>` | Manual core demo |
| `node helper/cli.js status [--app-id <id>]` | Read-only helper status |
| `node helper/cli.js install ...` | Real helper install/startup change (intentional test) |
| `node helper/cli.js uninstall [--app-id <id>] [--purge]` | Clean up helper install |
| `node helper/daemon.js --config <path>` | Foreground daemon debugging |
| `npm pack --dry-run` | Verify package contents |
| `git diff --check` | Check whitespace errors |

There is no build or lint script in `package.json`.
