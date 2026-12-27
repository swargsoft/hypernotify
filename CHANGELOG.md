# Changelog

All notable changes to `hypernotification` are documented here.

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
