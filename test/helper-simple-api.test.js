const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { EventEmitter } = require('node:events')
const helper = require('../helper')
const linux = require('../helper/service')
const win32 = require('../helper/platform/win32')
const darwin = require('../helper/platform/darwin')
const { makeTempDir, removeDir } = require('./helpers/temp')

const KEY = 'a'.repeat(64)
const KEY2 = 'b'.repeat(64)
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('simple-api-icon', 'utf8')
])
const PNG2 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('simple-api-icon-2', 'utf8')
])
const ELECTRON_VERSIONS = { electron: '30.0.0', node: '20.0.0' }

async function catchError (promise) {
  try {
    await promise
    return null
  } catch (err) {
    return err
  }
}

async function expectCode (promise, code) {
  const error = await catchError(promise)
  return error && error.code === code ? null : error || new Error('missing error for ' + code)
}

async function exists (filePath) {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

async function writePng (filePath, data = PNG) {
  await fs.writeFile(filePath, data)
  return filePath
}

function fakeSystemctl (unitDir = null) {
  const calls = []
  const stopped = new Set()
  const run = async (args) => {
    calls.push([...args])
    const sub = args[1]
    const unit = args[2]
    if (sub === 'stop' || sub === 'disable') stopped.add(unit)
    if (sub === 'start' || sub === 'restart') stopped.delete(unit)
    if (sub === 'is-active') {
      const existsOnDisk = unitDir !== null && await exists(path.join(unitDir, unit))
      const active = existsOnDisk && !stopped.has(unit)
      return {
        code: active ? 0 : 3,
        stdout: active ? 'active\n' : 'inactive\n',
        stderr: ''
      }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, run }
}

function fakeSpawn (pid = 4242) {
  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    child.pid = pid
    child.unref = () => {}
    return child
  }
  return { calls, spawn }
}

function fakeWinRunner (state = { run: new Map(), identity: new Map() }) {
  const calls = []
  const run = async (command, args) => {
    calls.push({ command, args: [...args] })
    if (command === 'taskkill.exe') return { code: 0, stdout: '', stderr: '' }
    if (command !== 'reg.exe') return { code: 0, stdout: '', stderr: '' }

    const action = args[0]
    if (action === 'query') {
      if (args[1] === win32.RUN_KEY) {
        const valueName = args[3]
        if (!state.run.has(valueName)) return { code: 1, stdout: '', stderr: 'missing' }
        return {
          code: 0,
          stdout: '\r\n' + win32.RUN_KEY + '\r\n    ' + valueName + '    REG_SZ    ' + state.run.get(valueName) + '\r\n',
          stderr: ''
        }
      }
      if (args[1].startsWith('HKCU\\Software\\Classes\\AppUserModelId\\')) {
        const values = state.identity.get(args[1])
        if (!values) return { code: 1, stdout: '', stderr: 'missing' }
        let out = '\r\n' + args[1] + '\r\n'
        for (const [name, value] of Object.entries(values)) {
          out += '    ' + name + '    REG_SZ    ' + value + '\r\n'
        }
        return { code: 0, stdout: out, stderr: '' }
      }
      return { code: 1, stdout: '', stderr: 'missing' }
    }
    if (action === 'add') {
      if (args[1] === win32.RUN_KEY) state.run.set(args[3], args[7])
      else state.identity.set(args[1], { ...(state.identity.get(args[1]) || {}), [args[3]]: args[7] })
      return { code: 0, stdout: '', stderr: '' }
    }
    if (action === 'delete') {
      if (args[1] === win32.RUN_KEY) state.run.delete(args[3])
      else state.identity.delete(args[1])
      return { code: 0, stdout: '', stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, run, state }
}

function fakeLaunchctl () {
  const calls = []
  const loaded = new Set()
  const runCommand = async (command, args) => {
    calls.push({ command, args })
    const sub = args[0]
    if (sub === 'bootstrap') {
      loaded.add(args[1] + '/' + path.basename(args[2], '.plist'))
      return { code: 0, stdout: '', stderr: '' }
    }
    if (sub === 'bootout') {
      loaded.delete(args[1])
      return { code: 0, stdout: '', stderr: '' }
    }
    if (sub === 'print') {
      if (loaded.has(args[1])) return { code: 0, stdout: '\tstate = running\n', stderr: '' }
      return { code: 113, stdout: '', stderr: 'Could not find service' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, loaded, runCommand }
}

function linuxOptions (dir) {
  const systemctl = fakeSystemctl(path.join(dir, '.config', 'systemd', 'user'))
  return {
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    runSystemctl: systemctl.run,
    systemctl,
    platform: 'linux'
  }
}

test('helper-simple-api: requiring the module does not install or change startup', async function (t) {
  const dir = await makeTempDir('hn-simple-import-')
  try {
    const result = spawnSync(process.execPath, ['-e', "require('./helper')"], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, HYPERNOTIFICATION_HELPER_HOME: dir },
      encoding: 'utf8'
    })
    t.is(result.status, 0, result.stderr)
    t.is(await exists(path.join(dir, '.config', 'hypernotification-helper', 'config.json')), false)
    t.is(await exists(path.join(dir, '.config', 'systemd')), false)
    t.is(typeof helper.enable, 'function')
    t.is(typeof helper.disable, 'function')
    t.is(typeof helper.status, 'function')
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: enable turns notifications on, status reports it, disable turns it off', async function (t) {
  const dir = await makeTempDir('hn-simple-basic-')
  try {
    const icon = await writePng(path.join(dir, 'icon.png'))
    const options = linuxOptions(dir)
    const paths = linux.resolveHelperPaths({ env: options.env, appId: 'my-app' })

    const enabled = await helper.enable({
      key: KEY,
      appId: 'my-app',
      appName: 'My App',
      icon,
      types: ['message']
    }, options)
    t.is(enabled.enabled, true)
    t.is(enabled.changed, true)
    t.is(enabled.state, 'active')
    t.is(enabled.appId, 'my-app')
    t.is(enabled.appName, 'My App')
    t.is(enabled.identity, 'custom')

    const config = JSON.parse(await fs.readFile(paths.configPath, 'utf8'))
    t.is(config.key, KEY)
    t.is(config.appId, 'my-app')
    t.is(config.appName, 'My App')
    t.is(config.icon, paths.iconPath)
    t.alike(config.types, ['message'])
    t.alike(await fs.readFile(paths.iconPath), PNG)
    t.is(await exists(paths.unitPath), true)

    const status = await helper.status({ appId: 'my-app' }, options)
    t.is(status.state, 'active')
    t.is(status.keySummary, KEY.slice(0, 12) + '...' + KEY.slice(-4))
    t.is(String(status.keySummary).includes(KEY), false, 'never exposes full key')

    const disabled = await helper.disable({ appId: 'my-app' }, options)
    t.is(disabled.enabled, false)
    t.is(disabled.removedConfig, true)
    t.is(disabled.removedUnit, true)
    t.is(disabled.purgedStorage, false)
    t.is(await exists(paths.unitPath), false)
    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.storage), true, 'receiver storage is preserved by default')

    const after = await helper.status({ appId: 'my-app' }, options)
    t.is(after.state, 'not-installed')
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: enable is safe on every app start and applies changed options', async function (t) {
  const dir = await makeTempDir('hn-simple-repeat-')
  try {
    const icon1 = await writePng(path.join(dir, 'icon1.png'), PNG)
    const icon2 = await writePng(path.join(dir, 'icon2.png'), PNG2)
    const options = linuxOptions(dir)
    const paths = linux.resolveHelperPaths({ env: options.env, appId: 'my-app' })
    const props = { key: KEY, appId: 'my-app', appName: 'My App', icon: icon1, types: ['message'] }

    const first = await helper.enable(props, options)
    t.is(first.changed, true)
    t.is(first.state, 'active')
    const startCount = () => options.systemctl.calls.filter((c) => c[1] === 'start' || c[1] === 'restart').length
    t.is(startCount(), 1)

    const second = await helper.enable({ ...props }, options)
    t.is(second.enabled, true)
    t.is(second.changed, false, 'unchanged options do not restart the helper')
    t.is(second.state, 'active')
    t.is(startCount(), 1, 'no second helper')
    t.is(options.systemctl.calls.filter((c) => c[1] === 'enable').length, 1)

    const changed = await helper.enable({
      key: KEY2,
      appId: 'my-app',
      appName: 'Renamed App',
      icon: icon2,
      types: ['message', 'alert']
    }, options)
    t.is(changed.changed, true)
    t.is(startCount(), 2, 'changed options restart the single helper')
    t.is(options.systemctl.calls.filter((c) => c[1] === 'restart').length, 1)
    const config = JSON.parse(await fs.readFile(paths.configPath, 'utf8'))
    t.is(config.key, KEY2)
    t.is(config.appName, 'Renamed App')
    t.alike(config.types, ['message', 'alert'])
    t.alike(await fs.readFile(paths.iconPath), PNG2)
    t.is(await exists(paths.storage), true, 'storage kept so old notifications are not re-popped')

    // Stop without uninstalling: enable must turn the helper back on.
    await helper.stop({ appId: 'my-app' }, options)
    const restarted = await helper.enable(props, options)
    t.is(restarted.changed, true)
    t.is(startCount(), 3)
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: enabling two apps and disabling one leaves the other running', async function (t) {
  const dir = await makeTempDir('hn-simple-multi-')
  try {
    const options = linuxOptions(dir)
    await helper.enable({ key: KEY, appId: 'app-a', appName: 'App A' }, options)
    await helper.enable({ key: KEY2, appId: 'app-b', appName: 'App B' }, options)

    const pathsA = linux.resolveHelperPaths({ env: options.env, appId: 'app-a' })
    const pathsB = linux.resolveHelperPaths({ env: options.env, appId: 'app-b' })
    t.is(await exists(pathsA.unitPath), true)
    t.is(await exists(pathsB.unitPath), true)
    t.not(pathsA.storage, pathsB.storage)

    await helper.disable({ appId: 'app-a' }, options)
    t.is(await exists(pathsA.unitPath), false)
    t.is(await exists(pathsB.unitPath), true)
    t.is((await helper.status({ appId: 'app-b' }, options)).state, 'active')
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: clear error messages and no writes for bad options', async function (t) {
  const dir = await makeTempDir('hn-simple-errors-')
  try {
    const icon = await writePng(path.join(dir, 'icon.png'))
    const badPng = path.join(dir, 'bad.png')
    await fs.writeFile(badPng, 'not a png')
    const missingIcon = path.join(dir, 'missing.png')
    const options = linuxOptions(dir)
    const base = { key: KEY, appId: 'my-app' }

    const cases = [
      [{ ...base, key: undefined }, 'INVALID_HELPER_CONFIG', 'requires key'],
      [{ ...base, key: 'short' }, 'INVALID_HELPER_CONFIG', '64'],
      [{ key: KEY }, 'INVALID_APP_ID', 'requires appId'],
      [{ ...base, appId: 'Bad_Id' }, 'INVALID_APP_ID', '[a-z0-9-]'],
      [{ ...base, appName: 'bad/name' }, 'INVALID_APP_NAME', 'reserved'],
      [{ ...base, icon: missingIcon }, 'INVALID_ICON', 'not found'],
      [{ ...base, icon: badPng }, 'INVALID_ICON', 'not a valid PNG'],
      [{ ...base, icon: 'relative.png' }, 'INVALID_ICON', 'absolute'],
      [{ ...base, types: 'message' }, 'INVALID_HELPER_CONFIG', 'types'],
      [{ ...base, unknown: true }, 'INVALID_HELPER_CONFIG', 'unknown enable option'],
      [{ ...base, appStorage: path.join(dir, 'nested', 'child') }, 'HELPER_STORAGE_CONFLICT', 'separate']
    ]
    // appStorage equal/nested with helper storage is checked at install time using resolved paths.
    const nestedAppStorage = path.join(dir, '.local', 'share', 'hypernotification-helper', 'apps', 'my-app', 'receiver', 'nested')
    cases[cases.length - 1][0].appStorage = nestedAppStorage

    for (const [props, code, hint] of cases) {
      const err = await catchError(helper.enable(props, options))
      t.ok(err, 'error thrown for ' + JSON.stringify(props))
      if (err) {
        t.is(err.code, code, 'code for ' + JSON.stringify(props))
        t.ok(String(err.message).includes(hint), 'message "' + err.message + '" mentions "' + hint + '"')
      }
    }
    t.is(options.systemctl.calls.length, 0, 'no systemctl calls for invalid input')
    const paths = linux.resolveHelperPaths({ env: options.env, appId: 'my-app' })
    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.unitPath), false)
    t.is(await exists(paths.iconPath), false)

    const valid = await helper.enable({ ...base, icon }, options)
    t.is(valid.enabled, true)
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: disable with purge deletes receiver storage', async function (t) {
  const dir = await makeTempDir('hn-simple-purge-')
  try {
    const options = linuxOptions(dir)
    const paths = linux.resolveHelperPaths({ env: options.env, appId: 'my-app' })
    await helper.enable({ key: KEY, appId: 'my-app' }, options)
    t.is(await exists(paths.storage), true)
    await helper.disable({ appId: 'my-app', purge: true }, options)
    t.is(await exists(paths.storage), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: Electron runtime sets ELECTRON_RUN_AS_NODE for the Linux daemon', async function (t) {
  const dir = await makeTempDir('hn-simple-electron-linux-')
  try {
    const options = linuxOptions(dir)
    const paths = linux.resolveHelperPaths({ env: options.env, appId: 'my-app' })
    options.versions = ELECTRON_VERSIONS
    options.nodePath = '/Applications/My App.app/Contents/MacOS/My App'

    const first = await helper.enable({ key: KEY, appId: 'my-app', appName: 'My App' }, options)
    t.is(first.enabled, true)
    const unit = await fs.readFile(paths.unitPath, 'utf8')
    t.ok(unit.includes('Environment="ELECTRON_RUN_AS_NODE=1"'), 'unit starts Electron binary as Node')

    const startCalls = () => options.systemctl.calls.filter((c) => c[1] === 'start' || c[1] === 'restart').length
    t.is(startCalls(), 1)
    const second = await helper.enable({ key: KEY, appId: 'my-app', appName: 'My App' }, options)
    t.is(second.changed, false, 'runtime env matches so no reinstall')
    t.is(startCalls(), 1)

    // Plain Node install followed by Electron install must apply the new runtime env.
    const plainDir = await makeTempDir('hn-simple-node-linux-')
    try {
      const plainOptions = linuxOptions(plainDir)
      const plainPaths = linux.resolveHelperPaths({ env: plainOptions.env, appId: 'my-app' })
      await helper.enable({ key: KEY, appId: 'my-app' }, plainOptions)
      t.is((await fs.readFile(plainPaths.unitPath, 'utf8')).includes('ELECTRON_RUN_AS_NODE'), false)
      const electronOptions = linuxOptions(plainDir)
      electronOptions.versions = ELECTRON_VERSIONS
      const upgraded = await helper.enable({ key: KEY, appId: 'my-app' }, electronOptions)
      t.is(upgraded.changed, true, 'Electron runtime applied')
      t.ok((await fs.readFile(plainPaths.unitPath, 'utf8')).includes('ELECTRON_RUN_AS_NODE=1'))
    } finally {
      await removeDir(plainDir)
    }
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: Electron runtime sets ELECTRON_RUN_AS_NODE in the macOS LaunchAgent plist', async function (t) {
  const dir = await makeTempDir('hn-simple-electron-macos-')
  try {
    const launchctl = fakeLaunchctl()
    const options = {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      runCommand: launchctl.runCommand,
      uid: 501,
      platform: 'darwin',
      versions: ELECTRON_VERSIONS,
      nodePath: '/Applications/My App.app/Contents/MacOS/My App'
    }
    const paths = darwin.resolveHelperPaths({ env: options.env, appId: 'my-app' })
    const first = await helper.enable({ key: KEY, appId: 'my-app', appName: 'My App' }, options)
    t.is(first.enabled, true)
    const plist = await fs.readFile(paths.plistPath, 'utf8')
    t.ok(plist.includes('<key>ELECTRON_RUN_AS_NODE</key>'), 'plist sets Electron Node mode')
    t.ok(plist.includes('<string>1</string>'))
    t.is(launchctl.calls.filter((c) => c.args[0] === 'bootstrap').length, 1)

    const second = await helper.enable({ key: KEY, appId: 'my-app', appName: 'My App' }, options)
    t.is(second.changed, false)
    t.is(launchctl.calls.filter((c) => c.args[0] === 'bootstrap').length, 1)
  } finally {
    await removeDir(dir)
  }
})

test('helper-simple-api: Electron runtime on Windows uses a launcher script and sets env on the daemon', async function (t) {
  const dir = await makeTempDir('hn-simple-electron-win-')
  try {
    const state = { run: new Map(), identity: new Map() }
    const runner = fakeWinRunner(state)
    const spawner = fakeSpawn()
    const options = {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir, APPDATA: dir, LOCALAPPDATA: dir },
      pathApi: path,
      runCommand: runner.run,
      spawn: spawner.spawn,
      platform: 'win32',
      versions: ELECTRON_VERSIONS,
      isProcessRunning: (pid) => pid === 4242,
      nodePath: path.join(dir, "My App's Electron"),
      daemonPath: path.join(dir, 'my app', 'app.asar', 'daemon.js')
    }
    const paths = win32.resolveHelperPaths({ env: options.env, pathApi: path, appId: 'my-app' })
    const result = await helper.enable({ key: KEY, appId: 'my-app', appName: 'My App' }, options)
    t.is(result.enabled, true)
    t.ok(state.run.has(paths.startupValueName))
    t.ok(String(state.run.get(paths.startupValueName)).includes(paths.launcherPath), 'Run value launches the env wrapper')
    t.is(spawner.calls.length, 1)
    t.is(spawner.calls[0].options.env.ELECTRON_RUN_AS_NODE, '1', 'daemon spawn gets Electron Node mode')
    const launcher = await fs.readFile(paths.launcherPath, 'utf8')
    t.ok(launcher.includes("$env:ELECTRON_RUN_AS_NODE = '1'"))
    t.ok(launcher.includes(options.nodePath.replace(/'/g, "''")))
    t.ok(launcher.includes(options.daemonPath))
    t.ok(launcher.includes(paths.configPath))

    const second = await helper.enable({ key: KEY, appId: 'my-app', appName: 'My App' }, options)
    t.is(second.changed, false)
    t.is(spawner.calls.length, 1, 'no second daemon')

    await helper.disable({ appId: 'my-app' }, options)
    t.is(await exists(paths.launcherPath), false, 'launcher removed on disable')

    // Without Electron, Windows startup command remains the original direct command.
    const plainOptions = { ...options, versions: {} }
    const plainRunner = fakeWinRunner({ run: new Map(), identity: new Map() })
    plainOptions.runCommand = plainRunner.run
    plainOptions.spawn = fakeSpawn().spawn
    await helper.enable({ key: KEY, appId: 'my-app' }, plainOptions)
    const commandLine = plainRunner.state.run.get(paths.startupValueName)
    t.ok(commandLine.includes(options.nodePath))
    t.is(commandLine.includes('-File'), false)

    const winScript = win32.buildLauncherScript({
      pathApi: path.win32,
      nodePath: "C:\\Program Files\\Bob's App\\My App.exe",
      daemonPath: 'C:\\Program Files\\Bob\'s App\\helper\\daemon.js',
      configPath: 'C:\\Users\\Bob\\AppData\\Roaming\\hypernotification-helper\\config.json',
      daemonEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    t.ok(winScript.includes("$env:ELECTRON_RUN_AS_NODE = '1'"))
    t.ok(winScript.includes("'C:\\Program Files\\Bob''s App\\My App.exe'"))
    t.ok(winScript.includes("--config 'C:\\Users\\Bob\\AppData\\Roaming\\hypernotification-helper\\config.json'"))
  } finally {
    await removeDir(dir)
  }
})
