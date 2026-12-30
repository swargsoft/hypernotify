# Installation

## Requirements

- **Node.js 20 or newer** (the package declares `"engines": { "node": ">=20" }`).
- **Git** and **npm** if you clone the repository or install from a local path.
- **Bare** is optional and only needed if you embed the core package in a Bare application.
- The desktop helper requires a supported OS: Linux, native Windows, or macOS. The core package
  itself runs in Node.js and Bare on supported platforms.

There is **no build step**. All runtime code is CommonJS; `package.json` has only the `test`
script. Installing dependencies does not generate or compile anything.

## Install as a dependency

```sh
npm install hypernotification
```

> Version `0.1.0` in this repository may not be published to your npm registry. If
> `npm install hypernotification` cannot find the package, use one of the local installation
> methods below.

## Install from a local clone directory

From your application's folder:

```sh
npm install ../hypernotification
```

The path is resolved relative to your app folder. You can also use an absolute path to the clone.

## Install from a local tarball

In the package checkout:

```sh
npm pack
```

This creates `hypernotification-0.1.0.tgz` in the checkout. In your application folder:

```sh
npm install ../hypernotification/hypernotification-0.1.0.tgz
```

## Clone the repository for development or testing

```sh
git clone https://github.com/swargsoft/hypernotify.git hypernotification
cd hypernotification
npm ci
npm test
```

- `npm ci` uses `package-lock.json`; `npm install` also works when you are changing dependencies.
- `npm test` runs `brittle-node test/*.test.js` using a local loopback test network and fake OS
  runners. It does not need the public network and does not install the helper or change startup
  settings.
- See [Cross-Platform Setup and Testing](cross-platform-setup.md) for PowerShell, CMD, Bash, and
  Zsh command variants.

## What `npm install` does and does not do

`npm install` installs the library only. It does **not**:

- install the desktop helper,
- start the background helper daemon, or
- add a login startup entry.

The desktop helper is only installed when your app calls `helper.enable()`/`helper.install()`, or
when you explicitly run `hypernotification-helper install` (or `node helper/cli.js install`).
Importing `hypernotification/helper` also has no side effects.

## Package entry points

| Usage | Target | Runtime |
| --- | --- | --- |
| `require('hypernotification')` | `index.js` | Node.js 20+ and Bare |
| `require('hypernotification/helper')` | `helper/index.js` | Node.js only (uses `node:fs`, `node:path`, `node:os`, `node:child_process`) |
| `npx hypernotification-helper` | `./helper/cli.js` via package `bin` | Node.js only |
| `node helper/cli.js ...` | `./helper/cli.js` in a checkout | Node.js only |

The `exports` map is:

- `.`: `index.js` for `require`, `bare`, `node`, and `default` conditions
- `./helper`: `helper/index.js` for `require` and `default` conditions

The package is CommonJS (`"type": "commonjs"`). There is no ESM entry; use `require()` or a
build tool's CommonJS interop. The core package does not load helper code.

## Included package files

`package.json` includes `index.js`, `src/`, `helper/`, `examples/`, `docs/`, `README.md`,
`USAGE.md`, and `CHANGELOG.md` in the package contents. You can inspect what would be packed with:

```sh
npm pack --dry-run
```

## Next steps

- [Quick Start](quick-start.md) — run the sender, receiver, and helper API
- [Integration Guide](integration-guide.md) — connect the package to an app
- [API Reference](api-reference.md) — full API and options
