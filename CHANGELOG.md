# Changelog

All notable changes to `hypernotification` are documented here.

## [Unreleased]

### Verification status

- Windows popup: tested on real Windows, working.
- Windows login startup: not tested yet.
- Linux popup on WSL2: failed (notification service did not start). Not tested on a real Linux
  desktop.
- macOS: not implemented yet.

### Added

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
  - Commands: `install --key <key> [--types a,b] [--app-storage <path>]`, `stop`, `status`,
    and `uninstall [--purge]`.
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
    `ToastNotification` and `ToastGeneric` XML from built-in Windows PowerShell 5.1, using the
    built-in Windows PowerShell AppUserModelID
    `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe` with **no
    shortcut creation**. Title/body/icon are passed through environment variables (never command
    arguments), title/body are inserted as XML text nodes so quotes, XML metacharacters,
    Unicode, and newlines are safe, and no shell is used. Popups display as **"Windows
    PowerShell"**; a custom app name and icon is future work. The notifier logs its Setting
    (PowerShell command, AppUserModelID, script path), captures and logs PowerShell stderr/errors,
    and reports failures as `NOTIFY_FAILED`; the PowerShell script writes errors to stderr and
    exits non-zero. The earlier WinForms `NotifyIcon.ShowBalloonTip` and custom shortcut/AUMID
    toast attempts were rejected after real-Windows tests showed no popup. Windows popup is
    tested on real Windows and working.
  - Registers per-user login startup in
    `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `HypernotificationHelper` using
    `reg.exe`, enforces the documented 260-character command-line limit
    (`STARTUP_COMMAND_TOO_LONG`), starts the daemon detached and hidden with a PID file, stops
    with `taskkill.exe /PID <pid> /T /F`, and supports `install`, `stop`, `status`,
    `uninstall [--purge]` without admin elevation or printing the full key.
  - Windows behavior is covered by fake command-runner/popup tests on the Linux host. Windows
    popup is tested on real Windows and working. Windows login startup is not tested yet. Linux
    popup on WSL2 failed (notification service did not start) and is not tested on a real Linux
    desktop. macOS is not implemented yet.
- Helper config, notifier, daemon, platform-selection, Windows adapter, and service tests using
  a local testnet, fake notifier, and fake systemctl/reg.exe/taskkill.exe/powershell.exe runners,
  with explicit POSIX path options and platform-aware permission checks so the suite can run on
  Windows; no real popups, systemd services, registry writes, or startup settings are touched.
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
