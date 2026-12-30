# Contributing and Development

Thanks for considering a contribution. This guide covers the repository layout, constraints,
verification commands, and submission workflow. For using the package, start at the
[documentation index](index.md).

## Repository layout

| Path | Contents |
| --- | --- |
| `index.js`, `src/` | Core package: validation/formatting, State ledgers, Hypercore/Hyperswarm wiring, public API |
| `helper/` | Node-only desktop helper: app API, CLI, config/identity/runtime, daemon, notifier, platform adapters |
| `examples/` | Runnable terminal sender/receiver and the Electron `hello-pear-electron` example |
| `test/` | Brittle tests, fixtures, and test helpers (local loopback DHT/testnet and temp directories) |
| `docs/` | Maintained documentation linked from the [README](../README.md) |
| `README.md` | Overview, quick start, API summary, integration, platform/testing summary, docs index |
| `USAGE.md` | Simple end-to-end app usage guide |
| `CHANGELOG.md` | Change history and verification notes |
| `package.json` | Exports, bin entry, scripts, engines, dependencies, published `files` |

`about.md`, `integrate-other-app.md`, `learn.md`, and `plan.md` are existing supplemental
notes/design history; check them against the current code before relying on them for behavior.

## Development setup

Requirements: Git, Node.js 20 or newer, npm.

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
```

`npm ci` installs dependencies from `package-lock.json`. There is **no build step** and no lint
script. The only package script is `npm test`, which runs `brittle-node test/*.test.js`.

## Coding constraints

- Keep the package CommonJS; there is no ESM package entry. Use `require()`, not `import`/`export`
  syntax in runtime files.
- **Core files** (`index.js`, `src/`) must not import Node-only `node:*` built-ins or helper code.
  This keeps the core usable in Bare; `test/module.test.js` enforces the CommonJS/no-`node:` rule.
- **Helper files** are Node-only and may use `node:fs`, `node:path`, `node:os`, and
  `node:child_process`. The core must not require the helper, and importing the helper must not
  install anything or start a daemon.
- Match the surrounding style (2-space indentation, no semicolons, space before function
  parentheses). Do not add dependencies unless necessary; document any dependency change.
- Keep existing public behavior and error codes stable unless the change is an intentional,
  documented API change with tests and doc updates.

## Tests and verification

Add or update tests in `test/*.test.js` for behavior changes. Existing tests must not be weakened
or deleted to make a change pass. Tests should:

- use `brittle`, temporary directories (`test/helpers/temp.js`), and a local loopback HyperDHT
  testnet (`test/helpers/testnet.js`) instead of the public network;
- use injected/fake adapters and command runners for Linux, Windows, and macOS helper tests so
  tests do not show real popups, write real startup/registry values, or register real services;
- avoid POSIX-only assumptions in cross-platform helper/platform tests; use `node:path` and the
  existing Windows-aware path/permission helpers.

Run the full suite before submitting:

```sh
npm test
```

Useful checks:

```sh
node helper/cli.js help        # CLI loads and prints usage
npm pack --dry-run             # inspect package contents (docs/, helper/, examples/, etc.)
git diff --check               # whitespace errors
node -e "console.log(typeof require('hypernotification'))" # prints "function"
```

Native OS CI is not configured yet. Fake-runner tests on the Linux host are not proof of real
Windows/macOS/Linux desktop startup or popup behavior; update the verification matrices in
[README.md](../README.md), [helper-guide.md](helper-guide.md), and
[cross-platform-setup.md](cross-platform-setup.md) only when those flows are actually tested on the
corresponding real environment.

## Documentation changes

- Keep `README.md` as the entry point with its table of contents and links to every guide in
  `docs/`.
- Put detailed reference material in the appropriate `docs/` page rather than duplicating large
  sections in the README.
- Document only behavior that exists in the implementation, including required flags, defaults,
  limits, error codes, and platform limitations.
- When changing commands, package scripts, exports, file paths, or behavior, update all affected
  docs and verify relative links and anchors. Examples should use real exported APIs and options.
- Preserve verification caveats: explicitly mark flows that have only fake-runner coverage or have
  failed/not been tested on WSL2, real Linux desktop, real macOS, or packaged Electron.
- Do not edit `CHANGELOG.md` history retroactively; add a new entry for new changes if appropriate.

Documentation-related checks:

```sh
# Confirm every relative Markdown link points to an existing file/anchor
# (use your editor or a link checker; review new/changed docs manually)
git diff --check
npm pack --dry-run
```

## Making and submitting changes

1. Create a focused branch from the current default branch.
2. Make the implementation/documentation change and add tests under `test/` where behavior changes.
3. Update affected docs and the package `files` list if you add shipped files.
4. Run `npm test`, `git diff --check`, and `npm pack --dry-run`.
5. Commit only relevant files. Do not commit generated data such as `hypernotification-data/`,
   temporary storage, logs, or local test artifacts.
6. Push to your fork or the repository and open a pull request describing the change, public
   behavior/API impact, and exact verification performed (including any OS flows not tested).

Do not publish to npm or force-push shared branches without maintainer coordination. Package
version/lint/CI changes should be called out separately in the pull request. See
[CHANGELOG.md](../CHANGELOG.md) for the current release and verification history.
