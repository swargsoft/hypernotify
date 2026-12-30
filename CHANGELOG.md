# Changelog

All notable changes to `hypernotification` are documented here.

## [Unreleased]

### Verification status

- Windows popup: tested on real Windows, working.
- Windows login startup: tested on real Windows, passed (after signing back in, the popup
  appeared without running `install` again).
- Windows custom registry identity (`DisplayName` + `IconUri` PNG under
  `HKCU\Software\Classes\AppUserModelId\<id>`): confirmed in a direct real-Windows test; the user
  then tested two apps with custom identity on real Windows and it worked, so the full two-app
  helper flow is verified on real Windows.
- Linux popup on WSL2: failed (notification service did not start). Linux desktop popup and login
  startup: **not tested on a real Linux desktop**.
- Packaged Electron apps: untested. The `ELECTRON_RUN_AS_NODE` daemon startup flow (simple
  `helper.enable` API in Electron) is covered by fake-runner tests only; **not tested on a real
  Electron app**.
- macOS (M10b): implemented and covered by fake `osascript`/`launchctl` runner tests on the Linux
  host; **not tested on a real Mac** (no real popup, LaunchAgent, or logout/login verification yet).

### Added

- Simple developer-facing app API on `require('hypernotification/helper')` (builds on the existing
  adapter functions; no duplicated helper logic):
  - `enable({ key, appId, appName?, icon?, types?, appStorage? }, options?)` is the one call to
    turn notifications on. It validates everything (including the icon file) before any write,
    starts one helper with login startup, and is safe to call on every app start: unchanged
    options are a no-op (`changed: false`, no second helper, no restart), changed options update
    the config and restart that same helper while keeping receiver storage (no repeated popups),
    and an inactive/stopped helper is turned back on.
  - `disable({ appId?, purge? }, options?)` stops that app's helper and removes config/startup;
    receiver storage is kept unless `purge: true`.
  - `status({ appId? }, options?)` is the existing read-only status call; it returns
    `active`/`inactive`/`not-installed` and never the full key.
  - Clearer `INVALID_ICON` messages now include the path and distinguish a missing file
    (`icon file not found: ...`) from a non-PNG (`icon file is not a valid PNG image: ...`),
    empty/oversized, non-regular, relative, or non-`.png` paths.
  - Electron runtime support: when `process.versions.electron` is present, the helper adds
    Electron's official `ELECTRON_RUN_AS_NODE=1` only to the background daemon environment:
    `Environment=` in the Linux systemd unit, `EnvironmentVariables` in the macOS LaunchAgent
    plist, a generated PowerShell launcher referenced by the Windows `Run` value, and the
    immediately spawned daemon env. The Electron app process is not changed. If the app disables
    Electron's `runAsNode` fuse, Electron ignores the variable; callers can pass `nodePath` to a
    real Node 20+ executable and `daemonPath` to an unpacked `daemon.js` in the second argument.
    Covered by fake-runner tests on the Linux host; **not tested on a real Electron app**.
  - `USAGE.md` developer guide (linked from `README.md` and included in package `files`): install,
    sender/receiver code, turning notifications on/off, full option tables, Electron example, OS
    support table, and common problems (key mismatch, icon errors, storage conflicts, WSL2/Linux,
    macOS limitations, Electron `runAsNode`, Windows startup command length). Examples use the
    real exported APIs and options.
  - New tests in `test/helper-simple-api.test.js`; no existing tests deleted or weakened. No new
    npm dependencies; core `src/`, public core API, and version `0.1.0` remain unchanged.
- Separate background helper files under `helper/` (not loaded by the core package API):
  - `helper/config.js` validates the v1 helper config, normalizes the sender key and type
    filters, and rejects missing, equal, or nested helper/app storage paths with
    `HELPER_STORAGE_CONFLICT`.
  - `helper/notifier.js` shows Linux desktop popups through `notify-send` using argument arrays
    (no shell), maps `priority` to urgency, and reports failures as `NOTIFY_FAILED`.
  - `helper/daemon.js` exports `startHelper()` and runs as `node helper/daemon.js --config
    <path>`, opening the receiver only in helper-owned storage, forwarding notifications to the
    notifier, logging warnings/popup failures without stopping, and closing cleanly on
    `SIGINT`/`SIGTERM`.
- Helper service lifecycle in `helper/service.js` and `helper/cli.js` (Linux adapter):
  - Commands: `install --key <key> [--types a,b] [--app-storage <path>] [--app-id <id>
    [--app-name <name>] [--icon <png>]]`, `stop [--app-id <id>]`, `status [--app-id <id>]`,
    and `uninstall [--app-id <id>] [--purge]`.
  - `install` validates config and storage separation before writing anything, writes config
    with mode `0600`, creates helper storage, writes a `systemd --user` unit with quoted absolute
    `ExecStart` arguments and `WantedBy=default.target`, and runs `daemon-reload`, `enable`, then
    `start` (`restart` when already installed).
  - `stop` preserves config/storage; `status` reports `active`/`inactive`/`not-installed` with a
    shortened key summary instead of the full key; `uninstall` removes service/config and
    preserves storage unless `--purge` is supplied.
  - Isolated paths via `HYPERNOTIFICATION_HELPER_HOME`; systemctl failures report
    `SERVICE_COMMAND_FAILED`.
- Platform adapter abstraction in `helper/platform/index.js` and `helper/platform/linux.js`:
  - Automatically selects the `linux` or `win32` adapter from `process.platform`; unsupported
    platforms report `UNSUPPORTED_PLATFORM`. CLI and daemon use the selected adapter while
    preserving injectable fake adapters/runners/notifiers for tests.
  - Shared config validation adds Windows drive/UNC path handling and case-insensitive,
    separator-normalized helper/app storage conflict checks.
- Native Windows helper adapter in `helper/platform/win32.js` and
  `helper/platform/win32-notify.ps1`:
  - Uses `%APPDATA%\hypernotification-helper\config.json`,
    `%LOCALAPPDATA%\hypernotification-helper\receiver`, and
    `%LOCALAPPDATA%\hypernotification-helper\helper.pid`, with
    `HYPERNOTIFICATION_HELPER_HOME` isolation override; no WSL, systemd, or `notify-send`.
  - Shows native Windows popups via WinRT `Windows.UI.Notifications.ToastNotificationManager` /
    `ToastNotification` and `ToastGeneric` XML from built-in Windows PowerShell 5.1. The legacy
    default and fallback uses the built-in Windows PowerShell AppUserModelID
    `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe` with **no
    shortcut creation**. Title/body/icon are passed through environment variables (never command
    arguments), title/body are inserted as XML text nodes so quotes, XML metacharacters,
    Unicode, and newlines are safe, and no shell is used. The notifier logs its Setting
    (PowerShell command, AppUserModelID, script path), captures and logs PowerShell stderr/errors,
    and reports failures as `NOTIFY_FAILED`; the PowerShell script writes errors to stderr and
    exits non-zero. The earlier WinForms `NotifyIcon.ShowBalloonTip` and shortcut/AUMID toast
    attempts were rejected after real-Windows tests showed no popup. Windows popup is tested on
    real Windows and working.
  - Registers per-user login startup in
    `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `HypernotificationHelper` using
    `reg.exe`, enforces the documented 260-character command-line limit
    (`STARTUP_COMMAND_TOO_LONG`), starts the daemon detached and hidden with a PID file, stops
    with `taskkill.exe /PID <pid> /T /F`, and supports `install`, `stop`, `status`,
    `uninstall [--purge]` without admin elevation or printing the full key.
  - Windows behavior is covered by fake command-runner/popup tests on the Linux host. Windows
    popup is tested on real Windows and working. Windows login startup is tested on real Windows
    and passed: after signing back in, the popup appeared without running `install` again. Linux
    popup on WSL2 failed (notification service did not start) and is not tested on a real Linux
    desktop. macOS is implemented (M10b) with fake-runner tests only; not tested on a real Mac.
- Helper config, notifier, daemon, platform-selection, Windows adapter, and service tests using
  a local testnet, fake notifier, and fake systemctl/reg.exe/taskkill.exe/powershell.exe runners,
  with explicit POSIX path options and platform-aware permission checks so the suite can run on
  Windows; no real popups, systemd services, registry writes, or startup settings are touched.
- M12 per-app helper identity and isolated instances:
  - CLI and Node-only `require('hypernotification/helper')` API accept the same
    `appId`/`appName`/`icon` install options and `appId` for `stop`/`status`/`uninstall`;
    omitted identity options preserve the legacy helper paths/config/startup/output/popup.
  - Strict validation (`INVALID_APP_ID`, `INVALID_APP_NAME`, `INVALID_ICON`,
    `INVALID_CLI_ARGS`) rejects traversal/metacharacters/reserved names/overlong values, unsafe
    names, and invalid/non-PNG/unreadable/empty/>1 MiB icons before writing files or changing
    startup; validated PNGs are copied into helper-owned per-app storage.
  - Per-app isolated config/storage/PID/systemd unit/Run value/icon paths; two apps and the legacy
    helper coexist without overwriting or cleaning each other; `--purge` scopes to one app.
  - Windows custom identity writes `DisplayName` and `IconUri` (PNG) under
    `HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>` via `reg.exe`
    without a shell, verifies readback (`POPUP_IDENTITY_FAILED` + rollback on failure), sends
    toasts with that AUMID, and retries once with the built-in PowerShell AUMID with a
    `POPUP_IDENTITY_FALLBACK` warning on missing identity/icon or script failure. An empty
    `ToastNotifier.Setting` is not treated as a failure. Linux `notify-send` receives
    `--app-name`/`--icon` arguments when configured.
  - Real-Windows verification: the user tested two apps with `--app-id`/`--app-name`/`--icon` on
    real Windows and it worked; Linux desktop popup/login startup and packaged Electron apps remain
    untested; macOS (M10b) is implemented with fake-runner tests only and not tested on a real Mac.
  - Linux bug fixes: legacy popup (`--app-id` omitted) forwards the original `notify-send`
    arguments without injecting `--app-name`/`--icon`; a failed `systemctl` install rolls back the
    config, unit, and copied icon files.
  - Version remains `0.1.0`; core `src/` and public core API unchanged; no new dependencies.
- macOS helper adapter (`helper/platform/darwin.js`, registered as `darwin` in
  `helper/platform/index.js`, M10b):
  - Same `install`/`stop`/`status`/`uninstall [--purge]` commands, config v1, storage separation,
    `HYPERNOTIFICATION_HELPER_HOME` override, and Node helper API as Linux/Windows, including
    `--app-id`/`--app-name`/`--icon` per-app isolation.
  - Native `/usr/bin/osascript` `display notification` popups with no shell; title/body/subtitle
    are read from environment variables via AppleScript `system attribute`. Custom Notification
    Center sender name/icon are not possible with `osascript` per Apple docs: `--app-name` is shown
    as the subtitle and `--icon` is validated/copied per app but not displayed.
  - Per-user LaunchAgent plists in `~/Library/LaunchAgents/` with `RunAtLoad` and escaped XML
    paths, `~/Library/Application Support/hypernotification-helper/` config/storage/icon/logs
    (mode `0600`), modern `launchctl bootstrap`/`bootout`/`print` with `gui/<uid>` targets, and
    rollback of config/plist/icon plus previous LaunchAgent reload if bootstrap fails.
  - Covered by `test/helper-macos.test.js` with fake `osascript`/`launchctl` runners on the Linux
    host; **not tested on a real Mac**. No new dependencies; Windows/Linux behavior unchanged.
- Package `bin` entry `hypernotification-helper` -> `./helper/cli.js` for shorter CLI usage from
  consuming apps; README adds a "Use in your app" section covering code usage, CLI, startup on
  app/node_modules moves or updates, and untested packaged Electron behavior.
- Helper is included in the published package `files` list; version remains `0.1.0`.

## [0.1.0] - 2026-12-26

### Added

- CommonJS package entry (`require('hypernotification')`) targeting Node.js, Bare, and the
  hello-pear-electron Bare worker.
- Sender/receiver peers over Hyperswarm, Corestore, and Hypercore with persistent sender key
  and history.
- Versioned v1 notification format with package-generated `id` and UTC `time`, required `type`
  and `title`, optional `body`, small JSON `data` object, and `priority` (`low`/`normal`/`high`).
- Strict input and remote-block validation with documented size/JSON limits, skipped-block
  `'warning'` events, and stable error codes.
- Receiver `types` filters with delivery-cursor tracking of filtered/skipped blocks.
- Offline catch-up from an online sender or from another online peer holding a copy of the
  missing blocks.
- Persistent local delivery ledger/cursor and separate local read state.
- Receiver read APIs: `markAsRead(id)`, `unreadCount()`, and `list({ type, limit })`.
- Clean idempotent shutdown and duplicate-free clean restarts.
- CommonJS terminal examples (`examples/sender.js`, `examples/receiver.js`).
- hello-pear-electron-shaped Electron desktop-popup example with Bare worker, preload bridge,
  renderer inbox, and Electron main-process `Notification` popup.
- Brittle test suite covering format, validation, CommonJS loading, type filters, offline
  catch-up, restarts, peer-copy catch-up, multiple receivers, read state, malformed remote
  blocks, and shutdown.
