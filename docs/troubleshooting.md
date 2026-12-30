# Troubleshooting and FAQ

This page lists real issues and error codes from the implementation. For detailed API rules see
[API Reference](api-reference.md); for helper architecture and paths see the
[Helper Guide](helper-guide.md).

## No notifications arrive or popups do not appear

### Sender key mismatch or new sender storage

Each sender storage folder has its own key. If you create a new sender storage folder on every
start, you get a new key. Use the same sender storage folder and pass the current `sender.key` to
receivers and `helper.enable`.

Check what the helper is configured with:

```js
const status = await helper.status({ appId: 'my-app' })
console.log(status.state, status.keySummary, status.configStatus)
// keySummary looks like "0123456789ab...cdef"
// The first 12 characters must match the start of sender.key.
```

If the key changed, call `helper.enable` again with the new `sender.key`. It updates config and
restarts that app's one helper while keeping receiver storage. If `status.state` is `'inactive'`
or `'not-installed'`, call `helper.enable` again (or `install`).

Also confirm:

- The sender called `listen()`; `send()` without `listen()` appends locally but does not make
  blocks reachable over the network.
- The receiver called `listen()` after `ready()` and attached `'notification'` before `listen()`.
- Receiver `types` filter includes the sent notification's `type` (or is omitted for all types;
  `[]` receives none).
- `status.configStatus` is `'ok'`; `'missing'`/`'invalid'` means the helper config is absent or
  invalid.

### Popup command failed (`NOTIFY_FAILED`)

The helper logs popup failures and keeps receiving; it does not stop the daemon.

- **Linux:** `notify-send` must exist and reach a notification daemon in the desktop session. Test
  `notify-send` manually in that session. WSL2 test failed because the notification service did
  not start.
- **Windows:** the helper invokes built-in `powershell.exe` with the bundled
  `helper/platform/win32-notify.ps1` script and captures stderr. Custom identity failures log
  `POPUP_IDENTITY_FALLBACK` and retry once with the built-in PowerShell AppUserModelID.
- **macOS:** `/usr/bin/osascript` `display notification` must be allowed in System Settings →
  Notifications. Failures are logged as `NOTIFY_FAILED`.

Run the daemon in the foreground with `node helper/daemon.js --config <path>` to see notifier
logging:
Linux helper service logs go through systemd (`journalctl --user -u hypernotification-helper` or
the per-app unit, when available); macOS writes `helper.log` and `helper.err.log` in the helper
data directory; the Windows detached daemon runs with ignored stdio, so use a foreground manual
daemon run to view its logs.

### Old notifications pop up again / want a clean reset

Each helper has its own receiver storage and delivery cursor. Reusing the same `appId` keeps that
storage and its delivery position, so old notifications are not replayed. A brand-new `appId`
starts with empty storage and may catch up and show recent notifications from that sender once.

`helper.disable({ appId })` keeps storage by default. Use `disable({ appId, purge: true })` (or
CLI `uninstall --app-id <id> --purge`) only when you want to delete stored notifications and
delivery/read state. For normal core receivers, use a fresh receiver storage directory to replay
history or change filters; manual editing of local state cores is not a supported API.

### Notification was sent while the sender or receiver/helper was offline

Receivers catch up only when the sender, or another peer that already has the missing blocks, is
online. Hypercore replication downloads from connected peers and does not use a central server.
Keep a peer online long enough for the receiver/helper to connect, then retry.

## Helper validation and lifecycle errors

### `INVALID_ICON`

`helper.enable`/`install` throws `INVALID_ICON` before writing files or changing startup. Messages
include the path:

- `icon must be an absolute path: ...` — pass a full path, not `./icon.png`.
- `icon must be a .png file: ...` — path must end in `.png`.
- `icon must be a local file path, not a URL: ...` — no URLs/`file:` URLs.
- `icon file not found: ...` — check path/case.
- `icon must be a regular file: ...` — directory/special file is not allowed.
- `icon file is empty: ...` or `icon file exceeds 1048576 bytes: ...`
- `icon file is not a valid PNG image: ...` — file does not start with PNG magic bytes.
- `icon path must not contain control characters: ...`

On Windows PowerShell use `(Resolve-Path .\assets\icon.png).Path`.

### `INVALID_APP_ID`

`appId` must be 1–64 characters of lowercase letters, numbers, and `-`, starting and ending with a
letter or number (regex `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`). It cannot be `default` or a
reserved Windows device name (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`). Dots,
underscores, uppercase, spaces, and path separators are rejected.

### `INVALID_APP_NAME`

`appName` must be non-empty UTF-8 text at most 64 UTF-8 bytes, with no leading/trailing whitespace,
no control/bidi/line-break characters, no Windows reserved characters `<>:"/\|?*`, no trailing dot
or space, and not a Windows device name. On Windows and Linux it is used for display identity; on
macOS it appears as the notification subtitle.

### `HELPER_STORAGE_CONFLICT`

Helper storage and `appStorage` must be separate: equal, nested, or reverse-nested paths are
rejected. Use separate folders. Windows comparison is case-insensitive and handles drive/UNC
paths.

### `INVALID_HELPER_CONFIG`

Check:

- `enable` requires `key` (64 hex characters) and `appId`; unknown props are rejected.
- `disable` allows only `appId` and `purge`; `purge` must be a boolean.
- `install` allows only `key`, `types`, `appStorage`, `appId`, `appName`, `icon`; `appName`/`icon`
  require `appId`.
- `types` must be an array of at most 128 valid type strings.
- Manual config JSON must be valid version `1` with allowed fields and absolute `storage` (and
  `appStorage` if present); see [Helper config](api-reference.md#helper-config-file-and-daemon).

### `HELPER_CONFIG_NOT_FOUND` / config `'missing'` or `'invalid'`

`status` reports `configStatus` as `'missing'` or `'invalid'`; the config file may be absent or
corrupt while the startup entry remains. Re-run `enable`/`install` to rewrite it, or
`uninstall`/`disable` to remove the stale startup entry. `helper/daemon.js --config <path>` rejects
a missing config. A key was rejected by `enable` as `INVALID_HELPER_CONFIG` if it is missing or not
64 hex characters; get the key from `sender.key` after `await sender.ready()`, not from a storage
path.

### `INVALID_CLI_ARGS`

The CLI rejects missing/duplicate/unknown flags, unexpected positional args, missing values,
`--app-name`/`--icon` without `--app-id`, `--purge` with a value, invalid `--types` empty entries,
and missing/unknown commands. It prints usage after the error and exits with status 1.

### `SERVICE_COMMAND_FAILED`

A required OS command failed or could not run:

- Linux: `systemctl --user daemon-reload`, `enable`, `start`/`restart`, `stop`, `is-active`.
  Check `systemctl --user` availability in the logged-in session.
- Windows: `reg.exe` query/add/delete or `taskkill.exe`/daemon launch.
- macOS: `launchctl bootstrap`/`bootout`/`print`. Check `man launchctl` and your user domain.

### `POPUP_IDENTITY_FAILED`

On Windows install, registering custom identity (`DisplayName`/`IconUri`) failed or readback
mismatched. Install rolls back the app's files/registry changes and reports this error. Check the
`HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>` registry permissions and
values, then retry. At popup time, missing/failing identity falls back to the built-in PowerShell
identity with a `POPUP_IDENTITY_FALLBACK` log warning instead of failing install.

### `STARTUP_COMMAND_TOO_LONG`

Windows `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` commands have a 260-character limit.
Move the app/`node_modules` to a shorter path or use `nodePath`/`daemonPath` options that produce a
shorter command; the package rejects the entry instead of writing a broken one.

### `UNSUPPORTED_PLATFORM`

The helper platform adapter exists only for `linux`, `win32`, and `darwin`. Other platforms reject
with `UNSUPPORTED_PLATFORM`. The core package itself is Node/Bare cross-platform.

## Platform-specific issues

### Linux and WSL2

- Real Linux desktop popup and login startup are **not tested in this repository**.
- WSL2 popup failed because the notification service did not start. WSL needs a running desktop
  notification service; `systemd --user` must be available for the service unit. Starting WSL
  automatically at Windows login, enabling linger, and other system-level startup changes are not
  performed by this package.
- Check `notify-send` manually in the desktop session before testing the helper.
- Verify the unit path and status: `systemctl --user status hypernotification-helper` (or
  `hypernotification-helper-<app-id>`); unit file is under
  `$XDG_CONFIG_HOME/systemd/user/` (default `~/.config/systemd/user/`).
- `HYPERNOTIFICATION_HELPER_HOME` redirects file paths only; it does not replace the real user
  systemd manager.

### macOS

- The adapter uses `/usr/bin/osascript` and `/bin/launchctl`; it is covered by fake-runner tests
  only and has **not been tested on a real Mac**.
- First notifications may prompt for permission for Script Editor/osascript. Check System
  Settings → Notifications.
- Notification Center attributes the banner to `osascript`/Script Editor. Custom sender
  name/icon are **not possible** with AppleScript `display notification`; `appName` is shown as the
  subtitle, and `icon` is validated/copied per app but not displayed. A separate signed app bundle
  would be required for custom sender attribution and is not included.
- Login startup uses modern `launchctl bootstrap gui/<uid> <plist>`, `bootout`, and `print`. Check
  `man launchctl` before installing. Logs are in the helper data directory (`helper.log`,
  `helper.err.log`).

### Windows

- No WSL, systemd, admin elevation, or shortcut is required. Popup uses WinRT
  `ToastNotificationManager`/`ToastNotification` from built-in PowerShell 5.1; startup is a
  per-user `HKCU\...\Run` value.
- Legacy/no-branding helpers use the built-in Windows PowerShell AppUserModelID and show as
  "Windows PowerShell". Use `--app-id` plus `--app-name`/`--icon` for custom registry identity.
- `HYPERNOTIFICATION_HELPER_HOME` maps file paths under the override but does **not** isolate real
  `HKCU` Run/identity registry writes or daemon spawning.
- `stop` kills the recorded PID tree with `taskkill.exe /PID <pid> /T /F` and removes the PID file;
  `status` reports active only if the startup value exists and its PID is running.

### Electron

- If the app disables Electron's `runAsNode` fuse, Electron ignores `ELECTRON_RUN_AS_NODE` and the
  daemon cannot start via the Electron executable. Keep the fuse enabled or pass a real Node 20+
  `nodePath` and an unpacked `daemonPath` in the second argument to `helper.enable`.
- Packaged Electron apps are **untested**. If `daemon.js` is inside `app.asar` and cannot be read,
  unpack the helper with your packager's `asarUnpack` setting and pass `daemonPath`.
- `require('hypernotification/helper')` is Node-only; call it in the Electron main process, not the
  renderer or Bare worker. `require('hypernotification')` can run in the Bare worker as in
  [`examples/electron`](../examples/electron/README.md).

## Core receiver/read-state issues

### `INVALID_CURSOR` / `INVALID_READ_STATE`

The local delivery ledger or read-state ledger is corrupted, has invalid shape/version/sequence/
ID, or a read record refers to an undelivered notification. `ready()` fails closed instead of
silently replaying or skipping history. Use a fresh receiver storage directory (or restore a
backup) to recover; do not edit internal cores manually.

### `INVALID_ID` / `NOTIFICATION_NOT_FOUND` on `markAsRead(id)`

- `INVALID_ID`: ID is not `<this-receiver-key-hex>:<canonical-index>`, has the wrong key prefix, or
  malformed index. Use the exact `notification.id` received/listed for this sender key.
- `NOTIFICATION_NOT_FOUND`: the notification ID has not been delivered to this receiver (unknown,
  future, filtered-out, skipped, or foreign). Wait for delivery; filtered/skipped blocks can never
  be marked read.

### `INVALID_LIST_OPTIONS`

`list()` accepts only `type` (valid notification type) and `limit` (integer 1–500). Unknown keys,
`sender` calls, invalid types, or out-of-range/non-integer limits reject.

### `INVALID_NOTIFICATION` on `send()`

The input must be a plain object with exactly `type`, `title`, optional `body` (string),
optional `data` (plain JSON object within 2048 bytes compact UTF-8 and depth ≤ 8 with no cycles,
functions, symbols, non-finite numbers, sparse arrays, or `__proto__`/`constructor`/`prototype`
keys), optional `priority` (`low`/`normal`/`high`), and no `id`/`time`/`v`/unknown fields. The
encoded block must be ≤ 16384 bytes. The error message identifies the field; nothing is appended
on failure.

### Skipped blocks / `warning` events

Malformed, unsupported, oversized, or draft-shape remote blocks emit `'warning'` with
`{ code, message, index }` and advance the delivery cursor; they are never delivered/listed/
counted/markable. Warning codes include `INVALID_FORMAT`, `INVALID_JSON`, `UNSUPPORTED_VERSION`,
`OVERSIZED_BLOCK`, `ID_MISMATCH`, `INVALID_TYPE`, `INVALID_TITLE`, `INVALID_BODY`,
`INVALID_PRIORITY`, `INVALID_DATA`, and `INVALID_TIME`.

### `NOT_READY` / `CLOSED` / role errors

- `NOT_READY`: call and await `ready()` before `listen()`, `send()`, `markAsRead()`,
  `unreadCount()`, or `list()`.
- `CLOSED`: the instance is closed or closing; all public methods reject this.
- `NOT_WRITABLE`: `send()` called on a receiver (opened with `key`).
- `NOT_RECEIVER`: read/list/unread methods called on a sender (opened without `key`).

## Storage and data reset

- **Core sender:** reuse the same storage directory to keep the key and history. For a new feed,
  use a new directory (new key). Deleting sender storage loses the key/ability to append to that
  feed.
- **Core receiver:** reuse the same storage/key to keep blocks, delivery cursor, and read state.
  Use fresh storage to replay history with a different type filter. Use a separate receiver
  storage per sender key/subscription.
- **Desktop helper:** config/storage/icon live under the platform helper directories (see
  [Helper Guide](helper-guide.md#platform-paths-and-behavior)). `disable`/`uninstall` without
  purge keeps storage; `purge: true`/`--purge` deletes it. Other apps and the legacy helper are
  isolated when scoped by `appId`.
