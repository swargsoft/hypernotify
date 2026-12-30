# hypernotification Documentation

`hypernotification` is a CommonJS package for peer-to-peer notifications over Hyperswarm,
Corestore, and Hypercore. This directory contains the maintained guides. The root
[README](../README.md) has a short overview and quick start.

## Guides

| Guide | What it covers |
| --- | --- |
| [Installation](installation.md) | npm/local directory/tarball installation, requirements, package entry points, what install does not do |
| [Quick Start](quick-start.md) | Clone, test, run terminal sender/receiver, minimal app code, desktop helper enable/disable |
| [API Reference](api-reference.md) | Complete core API, notification format, events, errors, helper Node API, helper CLI, config format |
| [Desktop Helper Guide](helper-guide.md) | Background helper architecture, per-app isolation, identity/icon rules, OS paths and startup behavior, Electron runtime |
| [Integration Guide](integration-guide.md) | Node apps, browser/frontend bridge, Electron main/Bare worker, Bare, event routing, helper integration |
| [Cross-Platform Setup and Testing](cross-platform-setup.md) | Prerequisites, clone/install/test/demo commands for Windows PowerShell/CMD and Linux/macOS Bash/Zsh, OS notes |
| [Testing Guide](testing.md) | Package test suite vs. testing your own app, integration test patterns, safe helper testing, verification checklists |
| [Troubleshooting and FAQ](troubleshooting.md) | Real errors, key mismatch, icons, storage conflicts, platform/Electron issues, cleanup/reset |
| [Architecture](architecture.md) | Core data flow, Hypercore/Corestore/Hyperswarm roles, ledgers, helper daemon/service adapters, security model |
| [Contributing and Development](contributing.md) | Repository layout, coding constraints, test/build commands, documentation checks, submission workflow |

## Additional repository documents

- [README](../README.md) — project overview and summary reference
- [USAGE](../USAGE.md) — simpler end-to-end guide focused on app code calls to the helper
- [CHANGELOG](../CHANGELOG.md) — change history and verification notes
- [Electron example](../examples/electron/README.md) — hello-pear-electron-shaped desktop-popup example
- [examples/sender.js](../examples/sender.js) and [examples/receiver.js](../examples/receiver.js) —
  runnable terminal examples
- [about.md](../about.md), [integrate-other-app.md](../integrate-other-app.md),
  [learn.md](../learn.md), and [plan.md](../plan.md) — earlier supplemental design/learning
  notes; use the maintained docs above for current rules and verification status

## Quick facts

- **Package name/version:** `hypernotification` `0.1.0`
- **License:** MIT
- **Runtime:** Node.js 20+, CommonJS; core also targets Bare; helper is Node-only
- **Platforms:** core Node/Bare is cross-platform; helper supports `linux`, `win32`, `darwin`
- **Exports:** `.` → `index.js`; `./helper` → `helper/index.js`; bin `hypernotification-helper` →
  `./helper/cli.js`
- **Scripts:** `npm test` only; no build or lint script
- **Repository:** <https://github.com/swargsoft/hypernotify>

## Verification status at a glance

- Windows native popup, login startup, and custom registry identity (including two isolated apps)
  were tested on real Windows and passed.
- Linux desktop popup/login startup are implemented but **not tested on a real Linux desktop**;
  WSL2 popup failed because the notification service did not start.
- The macOS adapter is implemented and covered by fake-runner tests only; **not tested on a real
  Mac**.
- Packaged Electron apps and the Electron `ELECTRON_RUN_AS_NODE` daemon startup flow are covered
  by fake-runner tests only; **not tested in a real Electron app**.
