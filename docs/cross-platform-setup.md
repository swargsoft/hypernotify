# Cross-Platform Setup and Testing

This guide covers installing the repository, running tests and demos, and setting up the desktop
helper on Windows, Linux, and macOS. The core package is CommonJS for Node.js 20+ (and Bare); the
desktop helper supports Linux, native Windows, and macOS.

## Prerequisites

- **Git**
- **Node.js 20 or newer** (`node --version`; `package.json` requires `>=20`)
- **npm** (comes with Node)
- **Bare** only if embedding the core package in a Bare application (not required for these
  steps)
- For the desktop helper: a supported OS and its normal user-session tools:
  - Linux: `systemd --user` session and `notify-send`/notification daemon
  - Windows: built-in Windows PowerShell 5.1 (`powershell.exe`); no WSL, systemd, or admin
    elevation
  - macOS: `/usr/bin/osascript` and `/bin/launchctl`

Check versions:

```sh
node --version
npm --version
git --version
```

## Clone and install dependencies

These commands work the same in PowerShell, CMD, Bash, and Zsh once Git and Node are installed:

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
```

`npm install` works too. `npm ci` installs dependencies from `package-lock.json`. Installing
dependencies does **not** install the desktop helper, start a daemon, or change login startup.

## Build step

There is **no build step and no build script** in `package.json`. The package is CommonJS and runs
directly from `index.js` and `helper/`. The only npm script is:

```sh
npm test
```

(which runs `brittle-node test/*.test.js`). There is no lint script. Optionally verify package
contents with `npm pack --dry-run`.

## Run the test suite

```sh
npm test
```

The tests use `brittle`, isolated temporary directories, a local loopback HyperDHT test network,
and fake OS runners/popup commands. They do not use the public network, show real popups, write
real startup entries, or touch real services/registry/LaunchAgents.

## Verify the checkout

Check that the core module loads and the helper CLI is present:

```sh
node -e "const H = require('hypernotification'); console.log(typeof H)"
node helper/cli.js help
```

- The first command prints `function`.
- The second prints the helper usage.

You can also verify what would be packed into the package:

```sh
npm pack --dry-run
```

## Run demos

### Windows PowerShell

Terminal 1 (sender):

```powershell
$env:HYPERNOTIFICATION_STORAGE = Join-Path $env:TEMP 'hypernotification-sender'
node examples/sender.js
```

Copy the 64-character `Sender key: ...`. Terminal 2 (receiver):

```powershell
$env:HYPERNOTIFICATION_STORAGE = Join-Path $env:TEMP 'hypernotification-receiver'
node examples/receiver.js <sender-key> message
```

Type a line in the sender window and press Enter; the receiver prints it. Stop with `Ctrl+C`.

Useful PowerShell variants:

```powershell
# Use the default storage instead of HYPERNOTIFICATION_STORAGE:
Remove-Item Env:HYPERNOTIFICATION_STORAGE -ErrorAction SilentlyContinue

# Filter multiple types:
node examples/receiver.js <sender-key> message,build.finished

# Resolve an absolute icon path for the helper:
(Resolve-Path .\assets\icon.png).Path
```

### Windows Command Prompt (CMD)

Terminal 1 (sender):

```bat
set HYPERNOTIFICATION_STORAGE=%TEMP%\hypernotification-sender
node examples\sender.js
```

Copy the 64-character `Sender key: ...`. Terminal 2 (receiver):

```bat
set HYPERNOTIFICATION_STORAGE=%TEMP%\hypernotification-receiver
node examples\receiver.js <sender-key> message
```

Type a line in the sender window and press Enter; the receiver prints it. Stop with `Ctrl+C`.

To clear the variable in a CMD session:

```bat
set HYPERNOTIFICATION_STORAGE=
```

### Linux and macOS (Bash or Zsh)

Terminal 1 (sender):

```sh
HYPERNOTIFICATION_STORAGE=/tmp/hypernotification-sender node examples/sender.js
```

Copy the 64-character `Sender key: ...`. Terminal 2 (receiver):

```sh
HYPERNOTIFICATION_STORAGE=/tmp/hypernotification-receiver node examples/receiver.js <sender-key> message
```

Or export the variable in each terminal before running:

```sh
export HYPERNOTIFICATION_STORAGE="$HOME/hypernotification-data/sender"
node examples/sender.js
```

Type a line in the sender window and press Enter; the receiver prints it. Stop with `Ctrl+C`.

### Verify restart and catch-up behavior

1. Send a line and confirm the receiver prints it.
2. Stop the receiver (`Ctrl+C`), send another line in the sender, then restart the receiver with
   the same storage and key.
3. Previously delivered notifications should not be printed again. The missed notification should
   catch up while the sender (or another peer holding those blocks) is online.
4. In your own code, check `unreadCount()`, `list()`, and `markAsRead(id)` behavior with the same
   receiver storage.

### Two-machine walkthrough

1. On machine A (with internet access to the public Hyperswarm DHT), run
   `node examples/sender.js` and copy the key.
2. On machine B, run `node examples/receiver.js <sender-key> message` from a checkout with
   dependencies installed (or from your app using the package).
3. Type lines on machine A; machine B receives them live.
4. Close B, send more lines on A, then reopen B with the same storage/key. Missed notifications
   catch up while A (or a peer with those blocks) is online. Previously delivered notifications
   are not re-emitted.

The examples and default helper use the public Hyperswarm DHT. For an isolated network, pass a
local HyperDHT-compatible node via the `dht` option in your own code.

## Desktop helper setup per OS

> Installing the helper creates a per-user login startup entry and starts the background daemon
> immediately. Run these only when you intend to test/use the helper, and uninstall when done.
> `npm install` and running the demos above do not install the helper.

Start a sender in one terminal and copy its key first (see demos above). Run helper commands from
the repository checkout.

### Linux (Bash/Zsh)

```sh
# Read-only status first
node helper/cli.js status

# Install the legacy helper (no --app-id)
node helper/cli.js install --key "<64-char-sender-key>" --types message
node helper/cli.js status

# Inspect the systemd user unit (if systemd --user is available)
systemctl --user status hypernotification-helper
# journal logs when available:
# journalctl --user -u hypernotification-helper

# Type a line in the sender terminal; confirm a desktop popup
# (test on a real Linux desktop session with a working notification service)

# Stop without removing config/startup/storage
node helper/cli.js stop

# Remove startup/config; receiver storage is kept unless --purge is added
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge
node helper/cli.js status
```

Named app with optional identity:

```sh
node helper/cli.js install --key "<64-char-sender-key>" \
  --app-id my-app --app-name "My App" --icon /absolute/path/icon.png --types message
node helper/cli.js status --app-id my-app
node helper/cli.js stop --app-id my-app
node helper/cli.js uninstall --app-id my-app --purge
```

Linux paths default to `~/.config/hypernotification-helper/...` and
`~/.local/share/hypernotification-helper/...` (or `XDG_CONFIG_HOME`/`XDG_DATA_HOME`); named apps
live under `apps/<app-id>/`. The systemd unit is
`~/.config/systemd/user/hypernotification-helper[-<app-id>].service`. Enable/install runs
`systemctl --user` (`daemon-reload`, `enable`, `start`/`restart`) and failures reject
`SERVICE_COMMAND_FAILED` and roll back.

### Windows PowerShell

```powershell
# Read-only status first
node helper/cli.js status

# Optional icon path (must be absolute .png, <= 1 MiB)
$icon = (Resolve-Path .\assets\icon.png).Path

# Install the legacy helper (no --app-id; popup shows fallback "Windows PowerShell" identity)
node helper/cli.js install --key '<64-char-sender-key>' --types message
node helper/cli.js status

# Inspect per-user startup entry (read-only)
Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'HypernotificationHelper'

# Type a line in the sender terminal; confirm a Windows toast appears

# Stop and remove
node helper/cli.js stop
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge
node helper/cli.js status
```

Two isolated named apps with custom identity (creates only their per-user startup/registry
entries; no admin elevation needed):

```powershell
# Create two small test PNG icons in TEMP (optional; adjust paths if using real icons)
Add-Type -AssemblyName System.Drawing
function New-TestPng ([string]$path, [System.Drawing.Color]$color) {
  $bmp = [System.Drawing.Bitmap]::new(64, 64)
  $graphics = [System.Drawing.Graphics]::FromImage($bmp)
  $graphics.Clear($color)
  $graphics.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
$iconA = Join-Path $env:TEMP 'hypernotification-app-a.png'
$iconB = Join-Path $env:TEMP 'hypernotification-app-b.png'
New-TestPng $iconA ([System.Drawing.Color]::FromArgb(255, 32, 120, 220))
New-TestPng $iconB ([System.Drawing.Color]::FromArgb(255, 220, 90, 32))

# Start two senders with separate storage in two windows and copy their keys:
#   $env:HYPERNOTIFICATION_STORAGE = Join-Path $env:TEMP 'hypernotification-sender-a'
#   node examples/sender.js
#   (and 'hypernotification-sender-b' in the second window)
$keyA = '<64-char-sender-key-from-sender-A>'
$keyB = '<64-char-sender-key-from-sender-B>'

node helper/cli.js install --key $keyA --app-id app-a --app-name 'App A' --icon $iconA
node helper/cli.js install --key $keyB --app-id app-b --app-name 'App B' --icon $iconB
node helper/cli.js status --app-id app-a
node helper/cli.js status --app-id app-b

Get-ItemProperty 'HKCU:\Software\Classes\AppUserModelId\Hypernotification.Helper.app-a' |
  Select-Object DisplayName, IconUri
Get-ItemProperty 'HKCU:\Software\Classes\AppUserModelId\Hypernotification.Helper.app-b' |
  Select-Object DisplayName, IconUri
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' |
  Select-Object HypernotificationHelper-app-a, HypernotificationHelper-app-b

# Send from each sender window; each toast should show its own name/icon.
# If custom identity is missing/fails at popup time, the helper logs
# POPUP_IDENTITY_FALLBACK and retries with the built-in PowerShell identity.

# Clean up only these two apps; the legacy helper is untouched
node helper/cli.js stop --app-id app-a
node helper/cli.js uninstall --app-id app-a --purge
node helper/cli.js stop --app-id app-b
node helper/cli.js uninstall --app-id app-b --purge
```

Windows paths default to `%APPDATA%\hypernotification-helper\...` and
`%LOCALAPPDATA%\hypernotification-helper\...`; named apps live under `apps\<app-id>\`. Startup is a
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value (`HypernotificationHelper` or
`HypernotificationHelper-<app-id>`) with a 260-character command limit
(`STARTUP_COMMAND_TOO_LONG`). Custom identity uses per-app registry keys under
`HKCU\Software\Classes\AppUserModelId\Hypernotification.Helper.<app-id>`.

### Windows Command Prompt (CMD)

CMD has no single-quoted strings or PowerShell cmdlets; pass values directly with double quotes:

```bat
node helper\cli.js status
node helper\cli.js install --key "<64-char-sender-key>" --types message
node helper\cli.js status

rem Read-only check of the startup value:
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v HypernotificationHelper

rem Type a line in the sender window; confirm a popup appears.

node helper\cli.js stop
node helper\cli.js uninstall
rem node helper\cli.js uninstall --purge
node helper\cli.js status
```

For a named app in CMD, use an absolute `.png` path such as
`C:\Users\you\assets\icon.png`:

```bat
node helper\cli.js install --key "<64-char-sender-key>" --app-id my-app --app-name "My App" --icon "C:\Users\you\assets\icon.png"
node helper\cli.js status --app-id my-app
node helper\cli.js uninstall --app-id my-app --purge
```

### macOS (Bash/Zsh)

```sh
# Check launchctl subcommands on your Mac before installing
man launchctl

# Small standalone popup test first (may prompt to allow Script Editor/osascript notifications)
/usr/bin/osascript -e 'display notification "Hypernotification test body" with title "Hypernotification"'

# Read-only status first
node helper/cli.js status

# Install the legacy helper
node helper/cli.js install --key "<64-char-sender-key>" --types message
node helper/cli.js status
launchctl print "gui/$(id -u)/hypernotification-helper"

# Type a line in the sender terminal; confirm a Notification Center banner
# (sender shows as osascript/Script Editor; appName is a subtitle for named apps)

# Named app example:
# node helper/cli.js install --key "<64-char-sender-key>" --app-id app-a --app-name 'App A' --types message
# node helper/cli.js status --app-id app-a
# launchctl print "gui/$(id -u)/hypernotification-helper-app-a"

# After logout/login, verify the LaunchAgent loaded automatically:
# launchctl print "gui/$(id -u)/hypernotification-helper"
# node helper/cli.js status

# Remove LaunchAgent/config; receiver storage is kept unless --purge
node helper/cli.js uninstall
# node helper/cli.js uninstall --purge
# node helper/cli.js uninstall --app-id app-a --purge
node helper/cli.js status
```

macOS paths default to `~/Library/Application Support/hypernotification-helper/...` (config,
storage, copied icon, `helper.log`, `helper.err.log`) and
`~/Library/LaunchAgents/hypernotification-helper[-<app-id>].plist`. `launchctl bootstrap`/`bootout`
/`print` with `gui/<uid>` targets are used. Custom sender name/icon in Notification Center are not
possible with AppleScript `display notification`; `appName` is shown as the subtitle and `icon` is
stored but not displayed.

## Isolated helper path override

For Linux/macOS tests, `HYPERNOTIFICATION_HELPER_HOME` redirects path resolution:

- Linux: `<home>/.config/...` and `<home>/.local/share/...`
- Windows: `<home>\AppData\Roaming\...` and `<home>\AppData\Local\...`
- macOS: `<home>/Library/Application Support/...` and `<home>/Library/LaunchAgents/...`

This overrides file paths only. It does **not** prevent real OS startup/service changes:
on Linux the CLI still calls `systemctl --user`, on Windows `install` still writes the real `HKCU`
Run/registry keys and starts a daemon, and on macOS it still calls `launchctl bootstrap`. The
package's automated tests inject fake adapters/runners instead.

## OS-specific issues and notes

| OS | Notes / issues |
| --- | --- |
| Linux | Helper login startup expects a desktop session with `systemd --user` and a notification daemon reachable by `notify-send`. WSL2 is not the same as a real Linux desktop session; the WSL2 popup test failed because the notification service did not start. Real Linux desktop popup/login startup are **not tested** in this repository. |
| Windows | No WSL/systemd/admin required. Use an absolute icon path (`(Resolve-Path .\icon.png).Path` in PowerShell; quoted full path in CMD). Long `Run` commands fail with `STARTUP_COMMAND_TOO_LONG` (260-char limit). `HYPERNOTIFICATION_HELPER_HOME` does not isolate real `HKCU` writes. Popup, login startup, custom identity, and two-app custom identity flow were verified on real Windows. |
| macOS | Modern `launchctl` (`bootstrap`/`bootout`/`print`) is used; verify with `man launchctl`. First popups may prompt for Script Editor/osascript notification permission; check System Settings → Notifications. Sender name/icon are fixed by AppleScript to `osascript`/Script Editor. Adapter is fake-runner tested only; **not tested on a real Mac**. |
| All | The public Hyperswarm DHT is used by default. Offline catch-up requires the sender or another peer holding the missing blocks to be online. `npm test` does not require the public network; demos and the default helper do. |

## Verification status matrix

| Area | Automated tests on Linux host | Real OS verification |
| --- | --- | --- |
| Core sender/receiver/read state/catch-up/shutdown | Passed (`npm test`, local loopback testnet and temp storage) | Node.js 20+ code is cross-platform; helper flow verified on real Windows |
| Config/identity/CLI/adapters | Passed with fake runners (Linux/Windows/macOS) | Windows helper flows verified on real Windows |
| Linux helper popup/login startup | Fake `notify-send`/`systemctl` tests pass | **Not tested on a real Linux desktop**; WSL2 popup failed (notification service did not start) |
| Windows helper popup/login startup/identity | Fake `powershell.exe`/`reg.exe`/`taskkill.exe` tests pass | **Popup working; login startup passed; custom registry identity and two-app flow worked on real Windows** |
| macOS helper popup/login startup | Fake `osascript`/`launchctl` tests pass | **Not tested on a real Mac** |
| Electron daemon startup / packaged Electron | Fake-runner tests only | **Not tested in a real Electron app; packaged apps untested** |

Native OS CI is not added yet. Fake tests on one host are not proof of untested OS flows.
