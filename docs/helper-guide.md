# Desktop Helper Guide

The desktop helper is a separate background receiver process that shows native desktop popups
from notifications appended by a sender. It has its **own storage**, its **own receiver**,
delivery cursor, and read state. It never opens your app's receiver storage and your app never
opens the helper's storage (unless you open those paths yourself). Your app and the helper may
therefore receive the same notification independently.

- **Node API:** `require('hypernotification/helper')` — Node-only; see
  [API Reference](api-reference.md#helper-api)
- **CLI:** `node helper/cli.js ...` or `npx hypernotification-helper ...`
- **Supported platforms:** Linux (`systemd --user` + `notify-send`), native Windows (PowerShell
  5.1 WinRT toast + `HKCU` Run startup), and macOS (LaunchAgent + `/usr/bin/osascript`). Other
  platforms reject with `UNSUPPORTED_PLATFORM`.

> **Warning:** installing/enabling the helper creates a per-user login startup entry and starts a
> background daemon immediately. `npm install`, importing `hypernotification`, and importing
> `hypernotification/helper` do **not** do this. Only call `enable`/`install` or run the CLI
> `install` when you want those changes.

## Quick controls

### From app code

```js
const path = require('node:path')
const helper = require('hypernotification/helper')

// Safe on every app start:
const result = await helper.enable({
  key: senderKey, // 64 hex characters from sender.key
  appId: 'my-app',
  appName: 'My App',
  icon: path.resolve(__dirname, 'assets', 'icon.png'),
  types: ['message']
})
console.log(result.state, result.changed)

const status = await helper.status({ appId: 'my-app' })
console.log(status.state, status.keySummary)

// Stop and remove config/startup; receiver storage is kept.
await helper.disable({ appId: 'my-app' })

// Also delete stored helper notifications:
// await helper.disable({ appId: 'my-app', purge: true })
```

### From the CLI

```sh
node helper/cli.js status
node helper/cli.js install --key <64-character-sender-key> --types message
node helper/cli.js status
node helper/cli.js stop
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge
```

From a consuming app, the package `bin` entry provides the same command:

```sh
npx hypernotification-helper install --key <64-character-sender-key> \
  --app-id my-app --app-name "My App" --icon /absolute/path/to/icon.png
npx hypernotification-helper status --app-id my-app
npx hypernotification-helper uninstall --app-id my-app
```

Full command/flag rules are in the [CLI reference](api-reference.md#helper-cli).

## What `enable` does

1. **Validate before writes.** Checks allowed props, the 64-hex key, `appId`, optional `appName`,
   optional `types`, optional `appStorage`, icon shape/existence/PNG signature/size, and storage
   separation. Invalid input throws a stable error code without writing files or touching startup.
2. **Check current state.** If this app already has a matching config/icon and an active helper
   with a matching daemon environment, it returns the current status with `enabled: true,
   changed: false` and does nothing else.
3. **Install or update.** Otherwise it copies the validated PNG into helper-owned storage, writes
   config and platform startup, registers Windows identity if custom branding is configured, and
   starts/restarts the daemon. Receiver storage is reused so old notifications are not replayed.
   Returns install fields plus `enabled: true`, `changed: true`, `state: 'active'`.

`enable` applies exactly the options you pass. Omitting an optional field on a later call removes
that option from the desired config (for example, omitting `icon` removes a previously copied
icon); existing receiver storage and delivery position are still kept.

`disable` stops that app's helper and removes its config and startup registration. Receiver
storage is kept by default; pass `purge: true` to delete it. Omitting `appId` on `disable`/`status`
/`stop`/`uninstall` operates on the legacy single helper; if you enabled with `appId: 'my-app'`,
use that `appId` for all later calls.

## Per-app isolation and identity

Multiple apps can each run an isolated helper on the same machine by passing a validated `appId`.
Each gets its own config, storage, PID (Windows), startup entry/unit/plist, and copied icon.

- `--app-name` and `--icon` require `appId`.
- A named app without appName/icon stays isolated but uses the platform's fallback popup identity
  (as does the legacy helper).
- Without `appId`, `stop`/`status`/`uninstall` target only the legacy helper; with `appId`, they
  target only that named app. Other apps and the legacy helper are untouched.

### `appId` rules

- 1–64 characters, lowercase ASCII `[a-z0-9-]`, starts and ends with `[a-z0-9]`.
- Rejects uppercase, dots, underscores, spaces, path separators, control characters, `default`, and
  Windows device names: `con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`.
- Error code: `INVALID_APP_ID`.

### `appName` rules

- Non-empty UTF-8 string, at most 64 UTF-8 bytes.
- No leading/trailing whitespace; no control characters, bidi characters, or line breaks.
- No Windows filename-reserved characters `<>:"/\|?*`; no trailing dot or space; not a Windows
  device name.
- Error code: `INVALID_APP_NAME`.
- On macOS this is shown as the notification **subtitle**; on Linux/Windows custom identity it is
  the display name where supported.

### `icon` rules

- Absolute local path to a `.png` file; no URLs, `file:` URLs, relative paths, directories, or
  control/NUL characters.
- Must exist as a readable regular file, be non-empty, start with the PNG magic signature, and be
  ≤ 1,048,576 bytes (1 MiB).
- Errors use `INVALID_ICON` with messages including the path, for example:
  `icon file not found: ...`, `icon file is not a valid PNG image: ...`,
  `icon file is empty: ...`, `icon file exceeds 1048576 bytes: ...`,
  `icon must be an absolute path: ...`, `icon must be a .png file: ...`.
- The validated PNG is copied into helper-owned per-app storage before use (mode `0600` on
  POSIX). Windows `IconUri` points to that copy, so moving/deleting the original source icon does
  not break the identity.
- On Windows PowerShell, resolve an absolute path with
  `(Resolve-Path .\assets\icon.png).Path`.

### Storage separation

Helper storage and optional `appStorage` must be separate: equal, nested, or reverse-nested paths
are rejected with `HELPER_STORAGE_CONFLICT`. Windows checks are case-insensitive and handle drive
and UNC paths and separator normalization. On POSIX paths are compared after resolution.

## Platform paths and behavior

### Linux

Implemented using a per-user systemd service and `notify-send`.

Default paths (with `HYPERNOTIFICATION_HELPER_HOME` override):

| Item | Legacy helper | Named app `appId` |
| --- | --- | --- |
| Config | `$XDG_CONFIG_HOME/hypernotification-helper/config.json` (default `~/.config/...`) | `$XDG_CONFIG_HOME/hypernotification-helper/apps/<app-id>/config.json` |
| Helper storage | `$XDG_DATA_HOME/hypernotification-helper/receiver` (default `~/.local/share/...`) | `$XDG_DATA_HOME/hypernotification-helper/apps/<app-id>/receiver` |
| Copied icon | helper data dir `icon.png` when configured | `$XDG_DATA_HOME/hypernotification-helper/apps/<app-id>/icon.png` |
| systemd user unit | `$XDG_CONFIG_HOME/systemd/user/hypernotification-helper.service` | `$XDG_CONFIG_HOME/systemd/user/hypernotification-helper-<app-id>.service` |

Behavior:

- Generated unit uses absolute Node executable, absolute `helper/daemon.js` path, quoted
  `ExecStart` arguments (paths with spaces work), `Restart=on-failure`, and
  `WantedBy=default.target`.
- Install runs `systemctl --user daemon-reload`, `enable`, then `start` (or `restart` if the unit
  already existed). Failures reject `SERVICE_COMMAND_FAILED` and roll back config/unit/icon changes.
- Popups use `notify-send` with argument arrays and no shell. Arguments include
  `--app-name=<name>` and `--icon=<copied-path>` only when configured, `--urgency=low|normal|critical`
  (`low→low`, `normal→normal`, `high→critical`), `--`, title, and body. If body is empty, the
  notification `type` is used as fallback body. Missing/failed `notify-send` is logged as
  `NOTIFY_FAILED` and does not stop the daemon.
- `status` uses `systemctl --user is-active <unit>`; missing unit file reports `not-installed`.
- `stop` runs `systemctl --user stop`; `uninstall` stops/disables, removes the unit file, reloads
  systemd, and removes config (and copied icon for named apps). Storage is preserved unless
  `--purge`.

**Login and WSL caveat:** `WantedBy=default.target` starts when the `systemd --user` manager starts
at Linux login. On WSL2, WSL must already be running and a user systemd session must be available;
starting WSL automatically at Windows login and enabling linger are separate system changes this
package does not perform. **Verification status:** Linux popup on WSL2 failed because the
notification service did not start; Linux desktop popup and login startup have **not been tested
on a real Linux desktop**.

`HYPERNOTIFICATION_HELPER_HOME` on Linux overrides the home used for `.config` and `.local/share`
paths; `XDG_CONFIG_HOME`/`XDG_DATA_HOME` are used otherwise. It does not replace the real systemd
user manager.

### Windows (native, no WSL required)

The helper runs as a native Windows Node process without WSL, `systemd`, `notify-send`, or
administrator elevation.

Default paths (with `HYPERNOTIFICATION_HELPER_HOME` override):

| Item | Legacy helper | Named app `appId` |
| --- | --- | --- |
| Config | `%APPDATA%\hypernotification-helper\config.json` | `%APPDATA%\hypernotification-helper\apps\<app-id>\config.json` |
| Helper storage | `%LOCALAPPDATA%\hypernotification-helper\receiver` | `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\receiver` |
| PID file | `%LOCALAPPDATA%\hypernotification-helper\helper.pid` | `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\helper.pid` |
| Copied icon | `%LOCALAPPDATA%\hypernotification-helper\icon.png` when configured | `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\icon.png` |
| Login startup | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `HypernotificationHelper` | Same key, value `HypernotificationHelper-<app-id>` |
| Custom identity registry | none (uses built-in PowerShell AUMID) | `HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>` |
| PowerShell launcher | `%LOCALAPPDATA%\hypernotification-helper\start-helper.ps1` when `daemonEnv` is set | `%LOCALAPPDATA%\hypernotification-helper\apps\<app-id>\start-helper.ps1` when `daemonEnv` is set |

Behavior:

- **Popups:** native WinRT toast via `Windows.UI.Notifications.ToastNotificationManager` /
  `ToastNotification` and `ToastGeneric` XML, invoked from built-in Windows PowerShell 5.1
  (`powershell.exe`) with `-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File
  <script>` and `shell: false`. No shortcut is created.
- Legacy/default identity and fallback is the built-in Windows PowerShell AppUserModelID
  `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`.
- Title/body/icon hint are passed through environment variables (`HYPERNOTIFICATION_POPUP_TITLE`,
  `HYPERNOTIFICATION_POPUP_BODY`, `HYPERNOTIFICATION_POPUP_ICON`) and inserted as XML text nodes, so
  quotes, `<`, `&`, Unicode, and newlines are safe. Body falls back to notification type when
  empty; high priority uses the `Warning` toast icon hint (`Info` otherwise).
- **Custom identity:** when a named app has `appName` and/or `icon`, install writes `DisplayName`
  and/or `IconUri` (copied PNG path) under the per-app registry key via `reg.exe` argument arrays
  without a shell, verifies readback, and uses `CreateToastNotifier(<aumid>)`. Registration
  failure rolls back and reports `POPUP_IDENTITY_FAILED`. At toast time, a missing identity
  key/icon or failing custom toast logs `POPUP_IDENTITY_FALLBACK` and retries once with the
  built-in PowerShell AUMID without stopping the daemon. An empty `ToastNotifier.Setting` is not
  treated as a failure.
- **Login startup:** per-user `HKCU\...\Run` value containing quoted absolute node, daemon.js, and
  config paths. Windows documents a 260-character command-line limit for this value; `install`
  rejects `STARTUP_COMMAND_TOO_LONG` instead of writing an overlong entry. When `daemonEnv` is set
  (including Electron `ELECTRON_RUN_AS_NODE=1`), install generates a PowerShell launcher and the
  `Run` value invokes that launcher.
- Install also starts the daemon immediately as a detached hidden process and records its PID.
  Reinstall stops the old PID, updates config/startup, and starts a new daemon.
- `stop` uses `taskkill.exe /PID <pid> /T /F` when the PID is running and removes the PID file.
  `status` reads the `Run` value and checks whether the recorded PID is running.
- `uninstall` stops the process, deletes that app's `Run` value, and for named apps deletes its
  identity registry key, copied icon, and launcher. Config is removed; storage is kept unless
  `--purge`.

**Verification status:** real Windows testing confirmed the popup, login startup after sign-in,
and custom registry identity. Two isolated apps with custom identity (`--app-id`/`--app-name`/
`--icon`) were tested on real Windows and worked. Fake `reg.exe`/`taskkill.exe`/`powershell.exe`
runner tests also run on Linux. `HYPERNOTIFICATION_HELPER_HOME` maps overridden paths to
`AppData\Roaming` and `AppData\Local` under that home; it redirects files but does **not** isolate
the real `HKCU` Run/registry writes or process launch.

### macOS (implemented, not tested on a real Mac)

Uses Node built-ins plus `/usr/bin/osascript` and `/bin/launchctl`.

Default paths (with `HYPERNOTIFICATION_HELPER_HOME` override):

| Item | Legacy helper | Named app `appId` |
| --- | --- | --- |
| Config | `~/Library/Application Support/hypernotification-helper/config.json` | `~/Library/Application Support/hypernotification-helper/apps/<app-id>/config.json` |
| Helper storage | `~/Library/Application Support/hypernotification-helper/receiver` | `~/Library/Application Support/hypernotification-helper/apps/<app-id>/receiver` |
| Logs | `~/Library/Application Support/hypernotification-helper/helper.log` and `helper.err.log` | `~/Library/Application Support/hypernotification-helper/apps/<app-id>/helper.log` and `helper.err.log` |
| Copied icon | `~/Library/Application Support/hypernotification-helper/icon.png` when configured | `~/Library/Application Support/hypernotification-helper/apps/<app-id>/icon.png` |
| LaunchAgent plist | `~/Library/LaunchAgents/hypernotification-helper.plist` | `~/Library/LaunchAgents/hypernotification-helper-<app-id>.plist` |

Behavior:

- Plist has unique `Label` (`hypernotification-helper` or `hypernotification-helper-<app-id>`),
  `RunAtLoad` true, absolute `ProgramArguments`, optional `StandardOutPath`/`StandardErrorPath`,
  and optional `EnvironmentVariables` (for `ELECTRON_RUN_AS_NODE` or `daemonEnv`). Config, plist,
  and icon are written with mode `0600`.
- Popups use `/usr/bin/osascript` `display notification` with `-e` argument arrays and no shell.
  Title/body/subtitle are read from environment variables via AppleScript
  `system attribute` (`HYPERNOTIFICATION_POPUP_TITLE`, `HYPERNOTIFICATION_POPUP_BODY`,
  `HYPERNOTIFICATION_POPUP_SUBTITLE`), so quotes, XML metacharacters, Unicode, and newlines are
  safe. Body falls back to notification type if empty. Failures are logged as `NOTIFY_FAILED`
  without stopping the daemon. Priority is not mapped to a macOS alert style.
- **Custom sender limitation:** AppleScript `display notification` accepts only body, `with title`,
  `subtitle`, and `sound name`. Notification Center attributes the banner to the notifying process
  (`osascript`/Script Editor), so a custom sender name and icon are **not possible** with this
  zero-dependency approach. `appName` is shown as the subtitle; `icon` is validated and copied per
  app but not displayed. Changing sender attribution would require a separate signed `.app`
  bundle/icon and extra tooling, which is not included.
- Login startup uses modern `launchctl bootstrap gui/<uid> <plist>`, `launchctl bootout
  gui/<uid>/<label>` for stop/uninstall, and `launchctl print gui/<uid>/<label>` for status.
  Check `man launchctl` in Terminal on your Mac before installing. Install rolls back
  config/plist/icon and restores a previous LaunchAgent if bootstrap fails, reporting
  `SERVICE_COMMAND_FAILED`.
- **Verification status:** covered by fake `osascript`/`launchctl` runner tests on Linux; **not
  tested on a real Mac** (no real popup, LaunchAgent, or logout/login verification yet).

## Electron runtime support

When `helper.enable`/`install` runs inside Electron (`process.versions.electron` is set),
`process.execPath` is the Electron executable rather than a separate `node`. The helper adds
Electron's official `ELECTRON_RUN_AS_NODE=1` environment variable **only** to the background
daemon environment and startup entry:

- Linux: `Environment="ELECTRON_RUN_AS_NODE=1"` in the systemd user unit
- macOS: `EnvironmentVariables` in the LaunchAgent plist
- Windows: generated PowerShell launcher referenced by the `Run` value
- Immediate daemon spawn: environment includes the variable

The Electron app process environment is not changed. If your app disables Electron's `runAsNode`
fuse, Electron ignores `ELECTRON_RUN_AS_NODE`; pass explicit absolute paths to a real Node 20+
runtime and an unpacked `daemon.js`:

```js
await helper.enable(
  { key: senderKey, appId: 'my-app', appName: 'My App' },
  {
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    daemonPath: 'C:\\Program Files\\My App\\helper-runtime\\node_modules\\hypernotification\\helper\\daemon.js'
  }
)
```

Packaged Electron apps are **untested** in this repository. If a packager keeps `daemon.js` inside
`app.asar` and the daemon cannot read it, unpack the helper with your packager's `asarUnpack`
setting and pass `daemonPath` as above. The Electron `ELECTRON_RUN_AS_NODE` flow is covered by
fake-runner tests only, not a real Electron app. See [Integration Guide](integration-guide.md#electron).

## Startup paths when your app moves or updates

`install` does not copy the helper into a central location. The startup entry stores **absolute
paths** to:

- the Node/Electron executable (`process.execPath`, or `nodePath` override),
- `helper/daemon.js` inside this package (for example
  `node_modules/hypernotification/helper/daemon.js`, or `daemonPath` override),
- the helper config file under the OS-specific helper data/config directory.

Consequences:

- **Update in place** (`npm install hypernotification@<newer>` in the same folder): the stored
  `daemon.js` path points to the updated file, so the next start/login loads new code. An
  already-running daemon keeps old code until you reinstall (which stops the old daemon and starts
  a new one) or restart the session. Re-run `install` if the Node executable path changed.
- **Move the app folder or `node_modules`**: stale absolute paths fail at login. Re-run
  `install`/`enable` from the new location to rewrite that app's startup entry (the old daemon is
  stopped first), or `uninstall --app-id ...` to remove the stale entry. Call one of these from
  your app installer/updater/uninstaller hooks.
- **Config, copied icon, and receiver storage live outside the app folder**, so moving/deleting the
  original icon does not break the copied identity. Storage is kept on uninstall unless `purge:
  true`/`--purge` is used.
- On Windows, `Run` values have a 260-character command-line limit; long paths reject
  `STARTUP_COMMAND_TOO_LONG`.

## Manual daemon run without startup registration

Create a JSON config (Linux paths shown; Windows uses absolute drive paths):

```json
{
  "v": 1,
  "key": "<64-character-sender-key>",
  "types": ["message"],
  "storage": "/home/you/.local/share/hypernotification-helper/receiver",
  "appStorage": "/home/you/hypernotification-data/app-receiver"
}
```

Run it in the foreground:

```sh
node helper/daemon.js --config /absolute/path/to/helper-config.json
```

Close any app receiver using the same notification feed if you want to see only helper popups,
send a notification, and confirm the popup appears. On Windows the terminal shows the logged
notifier Setting and PowerShell errors. Restarting with the same config/storage does not replay
old popups; sends made while stopped catch up when it reconnects (sender or another peer holding
those blocks must be online). Stop with `Ctrl+C`/`SIGTERM` (PowerShell: `Ctrl+C`). Popup failures
and malformed blocks are logged and do not stop the receiver loop. Tests inject a local testnet
DHT; normal runs use the public Hyperswarm DHT.

## Cleanup

- `helper.disable({ appId })` / `helper.uninstall({ appId })` / CLI `uninstall` removes startup
  registration and config for that app; receiver storage remains.
- Add `purge: true` / `--purge` only when you also want to delete stored notifications and
  delivery/read state.
- For the legacy helper, omit `appId`.
- On Windows, read-only inspection before/after cleanup:

```powershell
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'HypernotificationHelper'
Get-ItemProperty 'HKCU:\Software\Classes\AppUserModelId\Hypernotification.Helper.my-app'
```

- On macOS, inspect with `launchctl print "gui/$(id -u)/hypernotification-helper"` (or the per-app
  label) and `~/Library/LaunchAgents/hypernotification-helper*.plist`.
- On Linux, inspect with `systemctl --user status hypernotification-helper` (or the per-app unit) and
  `~/.config/systemd/user/hypernotification-helper*.service`.

## Verification matrix

| OS | Automated tests on Linux host | CI on native OS | Real desktop popup | Real login startup |
| --- | --- | --- | --- | --- |
| Linux | Passed with local testnet + fake `notify-send`/`systemctl`, including per-app identity/allocation | Not added yet | **Failed on WSL2** (notification service did not start); **not tested on real Linux desktop** | Not tested |
| Windows native | Fake adapter tests passed on Linux, including registry identity/fallback/isolation | Not added yet | **Tested on real Windows: legacy popup and custom registry identity; two-app custom helper flow worked** | **Tested on real Windows: passed** (after signing back in, popup appeared without running `install` again) |
| macOS | Fake `osascript`/`launchctl` runner tests passed on Linux, including per-app identity/isolation | Not added yet | **Not tested on a real Mac** | **Not tested on a real Mac** |

Packaged Electron apps are untested; the Electron daemon startup flow is fake-runner tested only.
Do not treat fake tests on this Linux host as proof of untested OS flows.
