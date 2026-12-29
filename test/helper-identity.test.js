const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const {
  validateHelperConfig,
  loadHelperConfig
} = require('../helper/config')
const win32 = require('../helper/platform/win32')
const service = require('../helper/service')
const notifier = require('../helper/notifier')
const { parseCliArgs, runCli } = require('../helper/cli')
const { makeTempDir, removeDir } = require('./helpers/temp')

const KEY = 'a'.repeat(64)
const KEY2 = 'b'.repeat(64)
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('hypernotification-test-png', 'utf8')
])
const POSIX = { platform: 'linux', pathApi: path.posix }

async function expectCode (promise, code) {
  let error = null
  try {
    await promise
  } catch (err) {
    error = err
  }
  return error && error.code === code ? null : error || new Error('missing error for ' + code)
}

function expectThrowCode (fn, code) {
  try {
    fn()
    return new Error('expected throw ' + code)
  } catch (err) {
    return err && err.code === code ? null : err
  }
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

function fakeLogger () {
  const logs = { info: [], warn: [], error: [] }
  return {
    logs,
    info: (...args) => logs.info.push(args),
    warn: (...args) => logs.warn.push(args),
    error: (...args) => logs.error.push(args)
  }
}

function fakeSpawn (pid = 4242) {
  const calls = []
  const children = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    child.pid = pid
    child.unrefCalled = false
    child.unref = () => { child.unrefCalled = true }
    children.push(child)
    return child
  }
  return { calls, children, spawn }
}

function fakeSystemctl (handler) {
  const calls = []
  const run = async (args) => {
    calls.push([...args])
    if (handler) return handler(args, calls)
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, run }
}

function parseRegValues (stdout) {
  const values = {}
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = line.trim().match(/^(\S+)\s+(REG_\w+)\s+(.*)$/)
    if (match && match[2].toUpperCase() === 'REG_SZ') values[match[1]] = match[3].trim()
  }
  return values
}

function createWinRegistryState () {
  return {
    run: new Map(),
    identity: new Map()
  }
}

function fakeWinRunner (state, options = {}) {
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
        const line = '    ' + valueName + '    REG_SZ    ' + state.run.get(valueName)
        return {
          code: 0,
          stdout: '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n' + line + '\r\n',
          stderr: ''
        }
      }
      if (args[1].startsWith('HKCU\\Software\\Classes\\AppUserModelId\\')) {
        const key = args[1]
        if (!state.identity.has(key)) return { code: 1, stdout: '', stderr: 'missing' }
        const values = state.identity.get(key)
        let out = '\r\nHKEY_CURRENT_USER\\Software\\Classes\\AppUserModelId\\' + key.split('\\').pop() + '\r\n'
        for (const [name, value] of Object.entries(values)) {
          out += '    ' + name + '    REG_SZ    ' + value + '\r\n'
        }
        return { code: 0, stdout: out, stderr: '' }
      }
      return { code: 1, stdout: '', stderr: 'missing' }
    }

    if (action === 'add') {
      if (args[1] === win32.RUN_KEY) {
        if (options.failRunAdd) return { code: 1, stdout: '', stderr: 'denied' }
        state.run.set(args[3], args[7])
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[1].startsWith('HKCU\\Software\\Classes\\AppUserModelId\\')) {
        if (options.failIdentityAdd) return { code: 1, stdout: '', stderr: 'denied' }
        const key = args[1]
        const name = args[3]
        const value = args[7]
        const current = state.identity.get(key) || {}
        current[name] = value
        if (options.mismatchIdentity && name === 'DisplayName') current[name] = 'WRONG'
        state.identity.set(key, current)
        return { code: 0, stdout: '', stderr: '' }
      }
    }

    if (action === 'delete') {
      if (args[1] === win32.RUN_KEY) {
        const valueName = args[3]
        if (!state.run.has(valueName)) return { code: 1, stdout: '', stderr: 'missing' }
        state.run.delete(valueName)
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[1].startsWith('HKCU\\Software\\Classes\\AppUserModelId\\')) {
        if (!state.identity.has(args[1])) return { code: 1, stdout: '', stderr: 'missing' }
        state.identity.delete(args[1])
        return { code: 0, stdout: '', stderr: '' }
      }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, run }
}

function makeWinPaths (dir, appId) {
  return win32.resolveHelperPaths({
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path,
    appId
  })
}

test('helper-identity: config validates optional identity fields and rejects invalid values', async function (t) {
  const dir = await makeTempDir('hypernotification-identity-config-')
  try {
    const icon = await writePng(path.join(dir, 'app-icon.png'))
    const valid = validateHelperConfig({
      v: 1,
      key: KEY,
      storage: '/tmp/helper-a',
      appId: 'my-app',
      appName: 'My App',
      icon
    }, POSIX)
    t.is(valid.appId, 'my-app')
    t.is(valid.appName, 'My App')
    t.is(valid.icon, icon)

    const legacy = validateHelperConfig({ v: 1, key: KEY, storage: '/tmp/helper-a' }, POSIX)
    t.is(Object.prototype.hasOwnProperty.call(legacy, 'appId'), false)
    t.is(Object.prototype.hasOwnProperty.call(legacy, 'appName'), false)
    t.is(Object.prototype.hasOwnProperty.call(legacy, 'icon'), false)

    const badIds = ['', 'Default', 'default', 'UPPER', 'a_b', 'a.b', '-a', 'a-', 'a b', 'con', 'nul', 'com1', 'lpt9', 'a/b', 'a\\b', 'a\nb', 'a'.repeat(65)]
    for (const appId of badIds) {
      t.is(expectThrowCode(() => validateHelperConfig({ v: 1, key: KEY, storage: '/tmp/h', appId }, POSIX), 'INVALID_APP_ID'), null, appId)
    }

    const badNames = ['', ' ', ' leading', 'trailing ', 'bad\u0001name', 'bad\u202ename', 'bad/name', 'bad\\name', 'bad:name', 'bad*name', 'name.', 'con', 'a'.repeat(65)]
    for (const appName of badNames) {
      t.is(expectThrowCode(() => validateHelperConfig({ v: 1, key: KEY, storage: '/tmp/h', appId: 'app', appName }, POSIX), 'INVALID_APP_NAME'), null, JSON.stringify(appName))
    }

    const badIcons = ['', 'relative.png', '/tmp/icon.ico', 'http://example.com/icon.png', '/tmp/bad\u0001.png', '/tmp/icon.PNG']
    for (const iconPath of badIcons) {
      const expected = iconPath === '/tmp/icon.PNG' ? 'INVALID_ICON' : 'INVALID_ICON'
      t.is(expectThrowCode(() => validateHelperConfig({ v: 1, key: KEY, storage: '/tmp/h', appId: 'app', icon: iconPath }, POSIX), expected), null, JSON.stringify(iconPath))
    }

    t.is(expectThrowCode(() => validateHelperConfig({ v: 1, key: KEY, storage: '/tmp/h', appName: 'My App' }, POSIX), 'INVALID_HELPER_CONFIG'), null)
    t.is(expectThrowCode(() => validateHelperConfig({ v: 1, key: KEY, storage: '/tmp/h', icon }, POSIX), 'INVALID_HELPER_CONFIG'), null)

    const file = path.join(dir, 'config.json')
    await fs.writeFile(file, JSON.stringify({ v: 1, key: KEY, storage: '/tmp/h', appId: 'my-app', appName: 'My App' }))
    const loaded = await loadHelperConfig(file)
    t.is(loaded.appId, 'my-app')
    t.is(loaded.appName, 'My App')
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: CLI parses identity flags strictly and leaves legacy commands unchanged', function (t) {
  const install = parseCliArgs([
    'install',
    '--key', KEY,
    '--app-id', 'build-app',
    '--app-name', 'Build App',
    '--icon', '/tmp/icon.png'
  ])
  t.is(install.command, 'install')
  t.is(install.appId, 'build-app')
  t.is(install.appName, 'Build App')
  t.is(install.icon, '/tmp/icon.png')

  t.alike(parseCliArgs(['install', '--key', KEY, '--types', '']), {
    command: 'install',
    key: KEY,
    types: [],
    appStorage: null
  })
  t.alike(parseCliArgs(['install', '--key', KEY, '--app-id=build-app']), {
    command: 'install',
    key: KEY,
    types: null,
    appStorage: null,
    appId: 'build-app'
  })
  t.alike(parseCliArgs(['stop', '--app-id', 'build-app']), { command: 'stop', appId: 'build-app' })
  t.alike(parseCliArgs(['status', '--app-id', 'build-app']), { command: 'status', appId: 'build-app' })
  t.alike(parseCliArgs(['uninstall', '--app-id', 'build-app', '--purge']), {
    command: 'uninstall',
    purge: true,
    appId: 'build-app'
  })
  t.alike(parseCliArgs(['uninstall', '--app-id=build-app']), {
    command: 'uninstall',
    purge: false,
    appId: 'build-app'
  })

  const bad = [
    ['install', '--key', KEY, '--app-name', 'Name'],
    ['install', '--key', KEY, '--icon', '/tmp/icon.png'],
    ['install', '--key', KEY, '--app-id'],
    ['install', '--key', KEY, '--app-id', 'a', '--app-id', 'b'],
    ['install', '--key', KEY, '--app-name'],
    ['install', '--key', KEY, '--app-id', 'a', '--icon'],
    ['stop', '--app-id'],
    ['stop', '--app-id', 'a', '--app-id', 'b'],
    ['status', '--app-id'],
    ['uninstall', '--app-id'],
    ['uninstall', '--app-id', 'a', '--app-id', 'b']
  ]
  for (const args of bad) {
    t.is(expectThrowCode(() => parseCliArgs(args), 'INVALID_CLI_ARGS'), null, JSON.stringify(args))
  }
})

test('helper-identity: Node helper entrypoint exposes install/stop/status/uninstall with CLI options', async function (t) {
  const helper = require('../helper')
  const pkg = require('../package.json')
  t.ok(pkg.exports['./helper'], 'package exposes helper subpath')
  t.is(pkg.exports['./helper'].require, './helper/index.js')
  t.is(typeof helper.install, 'function')
  t.is(typeof helper.stop, 'function')
  t.is(typeof helper.status, 'function')
  t.is(typeof helper.uninstall, 'function')

  const calls = []
  const fakeAdapter = {
    installHelper: async (input, options) => {
      calls.push({ method: 'install', input, options })
      return { ok: true }
    },
    stopHelper: async (options) => {
      calls.push({ method: 'stop', options })
      return { stopped: true }
    },
    getHelperStatus: async (options) => {
      calls.push({ method: 'status', options })
      return { state: 'active' }
    },
    uninstallHelper: async (options) => {
      calls.push({ method: 'uninstall', options })
      return { ok: true }
    }
  }
  const options = { adapter: fakeAdapter, env: { A: 'B' }, marker: 'ignored' }

  await helper.install({ key: KEY, appId: 'my-app', appName: 'My App', icon: '/tmp/i.png' }, options)
  await helper.stop({ appId: 'my-app' }, options)
  await helper.status({ appId: 'my-app' }, options)
  await helper.uninstall({ appId: 'my-app', purge: true }, options)
  await helper.stop({}, options)

  t.alike(calls[0].input, { key: KEY, appId: 'my-app', appName: 'My App', icon: '/tmp/i.png' })
  t.alike(calls[0].options.env, { A: 'B' })
  t.is(calls[0].options.marker, undefined)
  t.is(calls[1].options.appId, 'my-app')
  t.is(calls[2].options.appId, 'my-app')
  t.is(calls[3].options.appId, 'my-app')
  t.is(calls[3].options.purge, true)
  t.is(Object.prototype.hasOwnProperty.call(calls[4].options, 'appId'), false)
})

test('helper-identity: Windows paths isolate named apps and keep legacy paths unchanged', function (t) {
  const legacy = win32.resolveHelperPaths({
    env: {
      USERPROFILE: 'C:\\Users\\Alice',
      APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local'
    }
  })
  t.is(legacy.configPath, 'C:\\Users\\Alice\\AppData\\Roaming\\hypernotification-helper\\config.json')
  t.is(legacy.storage, 'C:\\Users\\Alice\\AppData\\Local\\hypernotification-helper\\receiver')
  t.is(legacy.pidPath, 'C:\\Users\\Alice\\AppData\\Local\\hypernotification-helper\\helper.pid')
  t.is(legacy.startupValueName, 'HypernotificationHelper')
  t.is(legacy.startupPath, 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\HypernotificationHelper')

  const a = win32.resolveHelperPaths({
    env: { HYPERNOTIFICATION_HELPER_HOME: 'D:\\home' },
    pathApi: path.win32,
    appId: 'app-a'
  })
  const b = win32.resolveHelperPaths({
    env: { HYPERNOTIFICATION_HELPER_HOME: 'D:\\home' },
    pathApi: path.win32,
    appId: 'app-b'
  })
  t.is(a.configPath, path.win32.join('D:\\home', 'AppData', 'Roaming', 'hypernotification-helper', 'apps', 'app-a', 'config.json'))
  t.is(a.storage, path.win32.join('D:\\home', 'AppData', 'Local', 'hypernotification-helper', 'apps', 'app-a', 'receiver'))
  t.is(a.pidPath, path.win32.join('D:\\home', 'AppData', 'Local', 'hypernotification-helper', 'apps', 'app-a', 'helper.pid'))
  t.is(a.startupValueName, 'HypernotificationHelper-app-a')
  t.is(a.startupPath, win32.RUN_KEY + '\\HypernotificationHelper-app-a')
  t.is(a.aumid, 'Hypernotification.Helper.app-a')
  t.is(a.identityRegistryKey, win32.APP_USER_MODEL_ID_REGISTRY_ROOT + '\\Hypernotification.Helper.app-a')
  t.not(a.configPath, b.configPath)
  t.not(a.storage, b.storage)
  t.not(a.pidPath, b.pidPath)
  t.not(a.startupValueName, b.startupValueName)
  t.not(a.identityRegistryKey, b.identityRegistryKey)

  t.is(expectThrowCode(() => win32.resolveHelperPaths({ appId: '../bad', pathApi: path }), 'INVALID_APP_ID'), null)
})

test('helper-identity: Windows installs two named apps with isolated files, startup values and registry identity', async function (t) {
  const dir = await makeTempDir('hn-id-win-apps-')
  const state = createWinRegistryState()
  const runner = fakeWinRunner(state)
  const spawner = fakeSpawn(4242)
  const iconA = await writePng(path.join(dir, 'icon-a.png'))
  const iconB = await writePng(path.join(dir, 'icon-b.png'))
  const options = {
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn,
    isProcessRunning: () => true
  }
  const pathsA = makeWinPaths(dir, 'app-a')
  const pathsB = makeWinPaths(dir, 'app-b')

  try {
    const resultA = await win32.installHelper({
      key: KEY,
      appId: 'app-a',
      appName: 'Application A',
      icon: iconA
    }, options)
    const resultB = await win32.installHelper({
      key: KEY2,
      types: ['message'],
      appId: 'app-b',
      appName: 'Application B',
      icon: iconB
    }, options)

    t.is(resultA.appId, 'app-a')
    t.is(resultB.appId, 'app-b')
    t.is(resultA.startupPath, win32.RUN_KEY + '\\HypernotificationHelper-app-a')
    t.is(resultB.startupPath, win32.RUN_KEY + '\\HypernotificationHelper-app-b')
    t.is(state.run.has('HypernotificationHelper-app-a'), true)
    t.is(state.run.has('HypernotificationHelper-app-b'), true)
    t.is(state.run.has('HypernotificationHelper'), false, 'legacy startup value untouched')

    const configA = JSON.parse(await fs.readFile(pathsA.configPath, 'utf8'))
    const configB = JSON.parse(await fs.readFile(pathsB.configPath, 'utf8'))
    t.is(configA.appId, 'app-a')
    t.is(configA.appName, 'Application A')
    t.is(configA.icon, pathsA.iconPath)
    t.is(configB.appId, 'app-b')
    t.is(configB.appName, 'Application B')
    t.is(configB.icon, pathsB.iconPath)
    t.is(configA.key, KEY)
    t.is(configB.key, KEY2)
    t.not(configA.storage, configB.storage)
    t.not(configA.icon, configB.icon)
    t.alike(await fs.readFile(pathsA.iconPath), PNG)
    t.alike(await fs.readFile(pathsB.iconPath), PNG)
    t.is(await fs.readFile(pathsA.pidPath, 'utf8'), '4242')
    t.is(await fs.readFile(pathsB.pidPath, 'utf8'), '4242')
    t.ok(await exists(pathsA.storage))
    t.ok(await exists(pathsB.storage))

    t.alike(state.identity.get(pathsA.identityRegistryKey), {
      DisplayName: 'Application A',
      IconUri: pathsA.iconPath
    })
    t.alike(state.identity.get(pathsB.identityRegistryKey), {
      DisplayName: 'Application B',
      IconUri: pathsB.iconPath
    })

    for (const call of runner.calls) {
      t.is(call.command === 'reg.exe' || call.command === 'taskkill.exe', true)
    }
    const addRunA = runner.calls.find((c) => c.command === 'reg.exe' && c.args[0] === 'add' && c.args[1] === win32.RUN_KEY && c.args[3] === 'HypernotificationHelper-app-a')
    t.ok(addRunA, 'app-a Run value was added')
    t.ok(addRunA.args[7].includes(pathsA.configPath))
    t.is(spawner.calls.length, 2)
    t.is(spawner.calls[0].args.at(-1), pathsA.configPath)
    t.is(spawner.calls[1].args.at(-1), pathsB.configPath)
    t.is(JSON.stringify(resultA).includes(KEY), false)
    t.is(JSON.stringify(resultB).includes(KEY2), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: Windows named app without branding uses isolated fallback and reinstall removes obsolete identity', async function (t) {
  const dir = await makeTempDir('hn-id-win-fallback-')
  const state = createWinRegistryState()
  const runner = fakeWinRunner(state)
  const spawner = fakeSpawn(4242)
  const icon = await writePng(path.join(dir, 'icon.png'))
  const pathsA = makeWinPaths(dir, 'app-a')
  const pathsB = makeWinPaths(dir, 'app-b')
  const options = {
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn,
    isProcessRunning: () => true
  }

  try {
    const plain = await win32.installHelper({ key: KEY, appId: 'app-a' }, options)
    t.is(plain.appId, 'app-a')
    t.is(state.identity.has(pathsA.identityRegistryKey), false)
    t.is(await exists(pathsA.iconPath), false)
    const plainStatus = await win32.getHelperStatus({
      env: options.env,
      pathApi: path,
      runCommand: runner.run,
      isProcessRunning: () => true,
      appId: 'app-a'
    })
    t.is(plainStatus.appId, 'app-a')
    t.is(plainStatus.identity, 'fallback')

    await win32.installHelper({ key: KEY, appId: 'app-a', appName: 'App A', icon }, options)
    t.is(state.identity.has(pathsA.identityRegistryKey), true)
    t.is(await exists(pathsA.iconPath), true)
    const customStatus = await win32.getHelperStatus({
      env: options.env,
      pathApi: path,
      runCommand: runner.run,
      isProcessRunning: () => true,
      appId: 'app-a'
    })
    t.is(customStatus.identity, 'custom')
    t.is(customStatus.appName, 'App A')

    await win32.installHelper({ key: KEY, appId: 'app-b', appName: 'App B', icon }, options)
    t.is(state.identity.has(pathsB.identityRegistryKey), true)

    await win32.installHelper({ key: KEY2, appId: 'app-a' }, options)
    t.is(state.identity.has(pathsA.identityRegistryKey), false, 'obsolete app-a identity removed')
    t.is(await exists(pathsA.iconPath), false, 'obsolete app-a copied icon removed')
    t.is(state.identity.has(pathsB.identityRegistryKey), true, 'app-b identity preserved')
    const configB = await loadHelperConfig(pathsB.configPath, { platform: 'win32', pathApi: path })
    t.is(configB.appId, 'app-b')
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: Windows validates icon files and rejects bad identity before files or commands', async function (t) {
  const dir = await makeTempDir('hn-id-win-invalid-')
  const sourceDir = path.join(dir, 'source')
  await fs.mkdir(sourceDir)
  const state = createWinRegistryState()
  const runner = fakeWinRunner(state)
  const spawner = fakeSpawn(4242)
  const options = {
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn
  }
  const paths = makeWinPaths(dir, 'app-a')

  try {
    const wrongMagic = path.join(sourceDir, 'wrong.png')
    await fs.writeFile(wrongMagic, 'not a png')
    const wrongExt = path.join(sourceDir, 'icon.ico')
    await writePng(wrongExt)
    const empty = path.join(sourceDir, 'empty.png')
    await fs.writeFile(empty, '')
    const tooBig = path.join(sourceDir, 'big.png')
    await fs.writeFile(tooBig, Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 1)]))
    const missing = path.join(sourceDir, 'missing.png')
    const dirIcon = path.join(sourceDir, 'dir.png')
    await fs.mkdir(dirIcon)

    const badInputs = [
      [{ key: KEY, appId: '../bad' }, 'INVALID_APP_ID'],
      [{ key: KEY, appId: 'UPPER' }, 'INVALID_APP_ID'],
      [{ key: KEY, appId: 'con' }, 'INVALID_APP_ID'],
      [{ key: KEY, appId: 'app-a', appName: 'bad/name' }, 'INVALID_APP_NAME'],
      [{ key: KEY, appName: 'No Id' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, icon: path.join(sourceDir, 'x.png') }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, appId: 'app-a', icon: 'relative.png' }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: 'https://example.com/icon.png' }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: missing }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: dirIcon }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: empty }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: wrongMagic }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: wrongExt }, 'INVALID_ICON'],
      [{ key: KEY, appId: 'app-a', icon: tooBig }, 'INVALID_ICON']
    ]

    for (const [input, code] of badInputs) {
      t.is(await expectCode(win32.installHelper(input, options), code), null, JSON.stringify(input))
    }
    t.is(runner.calls.length, 0, 'no registry command for invalid identity')
    t.is(spawner.calls.length, 0, 'no daemon spawn for invalid identity')
    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.storage), false)
    t.is(await exists(paths.iconPath), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: Windows identity write or readback failure rolls back and reports POPUP_IDENTITY_FAILED', async function (t) {
  const dir = await makeTempDir('hn-id-win-fail-')
  const icon = await writePng(path.join(dir, 'icon.png'))
  const paths = makeWinPaths(dir, 'app-a')

  try {
    for (const mode of ['add', 'readback']) {
      const state = createWinRegistryState()
      const runner = fakeWinRunner(state, mode === 'add' ? { failIdentityAdd: true } : { mismatchIdentity: true })
      const spawner = fakeSpawn(4242)
      const error = await win32.installHelper({
        key: KEY,
        appId: 'app-a',
        appName: 'App A',
        icon
      }, {
        env: { HYPERNOTIFICATION_HELPER_HOME: dir },
        pathApi: path,
        runCommand: runner.run,
        spawn: spawner.spawn
      }).then(() => null, (err) => err)
      t.is(error && error.code, 'POPUP_IDENTITY_FAILED', mode)
      t.is(spawner.calls.length, 0, mode + ' does not start daemon')
      t.is(state.run.has('HypernotificationHelper-app-a'), false, mode + ' no startup value')
      t.is(await exists(paths.configPath), false, mode + ' no config')
      t.is(await exists(paths.iconPath), false, mode + ' copied icon rolled back')
      t.is(state.identity.has(paths.identityRegistryKey), false, mode + ' no identity key')
    }
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: Windows stop/status/uninstall with app-id affect only that app', async function (t) {
  const dir = await makeTempDir('hn-id-win-life-')
  const state = createWinRegistryState()
  const runner = fakeWinRunner(state)
  const spawner = fakeSpawn(4242)
  const icon = await writePng(path.join(dir, 'icon.png'))
  const pathsA = makeWinPaths(dir, 'app-a')
  const pathsB = makeWinPaths(dir, 'app-b')
  const pathsLegacy = makeWinPaths(dir)
  const base = {
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn,
    isProcessRunning: (pid) => pid === 4242
  }

  try {
    await win32.installHelper({ key: KEY, appId: 'app-a', appName: 'App A', icon }, base)
    await win32.installHelper({ key: KEY2, appId: 'app-b', appName: 'App B', icon }, base)
    await win32.installHelper({ key: KEY }, base)
    const markerA = path.join(pathsA.storage, 'keep-a')
    const markerB = path.join(pathsB.storage, 'keep-b')
    await fs.writeFile(markerA, 'a')
    await fs.writeFile(markerB, 'b')
    state.identity.set(pathsA.identityRegistryKey + '-other', { DisplayName: 'Other' })

    const statusA = await win32.getHelperStatus({ ...base, appId: 'app-a' })
    t.is(statusA.appId, 'app-a')
    t.is(statusA.appName, 'App A')
    t.is(statusA.identity, 'custom')
    t.is(statusA.startupPath, win32.RUN_KEY + '\\HypernotificationHelper-app-a')

    const stoppedA = await win32.stopHelper({ ...base, appId: 'app-a' })
    t.is(stoppedA.stopped, true)
    t.is(state.run.has('HypernotificationHelper-app-a'), true, 'stop preserves startup value')
    t.is(state.run.has('HypernotificationHelper-app-b'), true)
    t.is(state.run.has('HypernotificationHelper'), true)
    t.is(await exists(pathsA.pidPath), false)
    t.is(await exists(pathsB.pidPath), true)
    t.is(await exists(pathsLegacy.pidPath), true)

    const uninstalledA = await win32.uninstallHelper({ ...base, appId: 'app-a' })
    t.is(uninstalledA.appId, 'app-a')
    t.is(state.run.has('HypernotificationHelper-app-a'), false)
    t.is(state.run.has('HypernotificationHelper-app-b'), true)
    t.is(state.run.has('HypernotificationHelper'), true)
    t.is(state.identity.has(pathsA.identityRegistryKey), false)
    t.is(state.identity.has(pathsA.identityRegistryKey + '-other'), true, 'unrelated identity key preserved')
    t.is(state.identity.has(pathsB.identityRegistryKey), true)
    t.is(await exists(pathsA.configPath), false)
    t.is(await exists(pathsA.iconPath), false)
    t.is(await exists(markerA), true, 'app-a storage preserved without purge')
    t.is(await exists(pathsB.configPath), true)
    t.is(await exists(pathsB.iconPath), true)
    t.is(await exists(markerB), true)
    t.is(await exists(pathsLegacy.configPath), true)

    const purgedB = await win32.uninstallHelper({ ...base, appId: 'app-b', purge: true })
    t.is(purgedB.purgedStorage, true)
    t.is(await exists(markerB), false)
    t.is(await exists(markerA), true, 'app-a storage still preserved')
    t.is(await exists(pathsLegacy.configPath), true)
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: Windows notifier uses custom AUMID env and falls back to built-in PowerShell AUMID on failure', async function (t) {
  t.is(typeof win32.APP_USER_MODEL_ID_REGISTRY_ROOT, 'string')
  t.is(win32.POPUP_ENV_KEYS.APP_USER_MODEL_ID, 'HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID')
  t.is(win32.POPUP_ENV_KEYS.REQUIRE_IDENTITY, 'HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY')

  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    process.nextTick(() => child.emit('close', 0))
    return child
  }
  const logger = fakeLogger()
  const custom = win32.createNotifier({
    spawn,
    scriptPath: 'C:\\helper\\win32-notify.ps1',
    logger,
    env: {},
    appId: 'build-app',
    appName: 'Build App',
    icon: 'C:\\data\\icon.png'
  })
  t.ok((logger.logs.info[0] || []).join(' ').includes('Hypernotification.Helper.build-app'))
  t.ok((logger.logs.info[0] || []).join(' ').includes('build-app'))
  await custom.notify({ type: 'note', title: 'T', body: 'B', priority: 'normal' })
  t.is(calls.length, 1)
  t.is(calls[0].options.env.HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID, 'Hypernotification.Helper.build-app')
  t.is(calls[0].options.env.HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY, '1')
  t.is(calls[0].options.env.HYPERNOTIFICATION_POPUP_TITLE, 'T')
  t.is(calls[0].options.env.HYPERNOTIFICATION_POPUP_BODY, 'B')

  const env = win32.buildPopupEnv({ title: 'T', body: 'B' }, {
    appUserModelId: 'Hypernotification.Helper.build-app',
    requireIdentity: true
  })
  t.is(env.HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID, 'Hypernotification.Helper.build-app')
  t.is(env.HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY, '1')

  for (const mode of ['exit', 'error', 'stderr']) {
    const attempts = []
    const fallbackLogger = fakeLogger()
    const fallbackNotifier = win32.createNotifier({
      spawn: (command, args, options) => {
        attempts.push({ command, args, options })
        const child = new EventEmitter()
        child.stdout = new EventEmitter()
        child.stderr = new EventEmitter()
        process.nextTick(() => {
          if (attempts.length === 1) {
            if (mode === 'exit') child.emit('close', 1)
            else if (mode === 'error') child.emit('error', new Error('custom failed'))
            else {
              child.stderr.emit('data', 'registry missing\n')
              child.emit('close', 0)
            }
          } else {
            child.emit('close', 0)
          }
        })
        return child
      },
      scriptPath: 'C:\\helper\\win32-notify.ps1',
      logger: fallbackLogger,
      env: {},
      appId: 'build-app',
      appName: 'Build App',
      icon: 'C:\\data\\icon.png'
    })
    await fallbackNotifier.notify({ type: 'note', title: 'T', body: 'B', priority: 'normal' })
    t.is(attempts.length, 2, mode + ' retried once')
    t.is(attempts[0].options.env.HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID, 'Hypernotification.Helper.build-app')
    t.is(Object.prototype.hasOwnProperty.call(attempts[1].options.env, 'HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID'), false)
    t.is(Object.prototype.hasOwnProperty.call(attempts[1].options.env, 'HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY'), false)
    t.ok(fallbackLogger.logs.warn.some((entry) => entry.join(' ').includes('POPUP_IDENTITY_FALLBACK')), mode + ' fallback warning logged')
  }

  const failingLogger = fakeLogger()
  const failing = win32.createNotifier({
    spawn: () => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      process.nextTick(() => child.emit('close', 1))
      return child
    },
    scriptPath: 'C:\\helper\\win32-notify.ps1',
    logger: failingLogger,
    env: {},
    appId: 'build-app',
    appName: 'Build App',
    icon: 'C:\\data\\icon.png'
  })
  t.is(await expectCode(failing.notify({ type: 'note', title: 'T', body: 'B' }), 'NOTIFY_FAILED'), null)

  const script = await fs.readFile(path.resolve(__dirname, '../helper/platform/win32-notify.ps1'), 'utf8')
  t.ok(script.includes('HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID'))
  t.ok(script.includes('HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY'))
  t.ok(script.includes('Software\\Classes\\AppUserModelId'))
  t.ok(script.includes('DisplayName'))
  t.ok(script.includes('IconUri'))
  t.ok(script.includes('$notifier.Setting'))
  t.ok(script.includes('IsNullOrWhiteSpace'), 'empty notifier Setting is handled as non-failure')
  t.is(script.includes('.lnk'), false)
  const win32Source = await fs.readFile(path.resolve(__dirname, '../helper/platform/win32.js'), 'utf8')
  t.is(win32Source.includes('.lnk'), false)
})

test('helper-identity: Linux resolves isolated app paths/units, installs two apps, copies icon and cleans one app only', async function (t) {
  const dir = await makeTempDir('hypernotification-identity-linux-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const icon = await writePng(path.join(dir, 'icon.png'))
  const pathsA = service.resolveHelperPaths({ env, appId: 'app-a' })
  const pathsB = service.resolveHelperPaths({ env, appId: 'app-b' })
  const legacy = service.resolveHelperPaths({ env })

  try {
    t.is(pathsA.configPath, path.join(dir, '.config', 'hypernotification-helper', 'apps', 'app-a', 'config.json'))
    t.is(pathsA.storage, path.join(dir, '.local', 'share', 'hypernotification-helper', 'apps', 'app-a', 'receiver'))
    t.is(pathsA.unitPath, path.join(dir, '.config', 'systemd', 'user', 'hypernotification-helper-app-a.service'))
    t.is(pathsA.unitName, 'hypernotification-helper-app-a.service')
    t.is(pathsA.iconPath, path.join(dir, '.local', 'share', 'hypernotification-helper', 'apps', 'app-a', 'icon.png'))
    t.not(pathsA.configPath, pathsB.configPath)
    t.not(pathsA.storage, pathsB.storage)
    t.not(pathsA.unitPath, pathsB.unitPath)
    t.is(legacy.unitName, service.UNIT_NAME)

    const fake = fakeSystemctl()
    await service.installHelper({ key: KEY, appId: 'app-a', appName: 'App A', icon }, { env, runSystemctl: fake.run })
    await service.installHelper({ key: KEY2, appId: 'app-b', appName: 'App B', icon }, { env, runSystemctl: fake.run })
    await service.installHelper({ key: KEY }, { env, runSystemctl: fake.run })

    const configA = JSON.parse(await fs.readFile(pathsA.configPath, 'utf8'))
    const configB = JSON.parse(await fs.readFile(pathsB.configPath, 'utf8'))
    t.is(configA.appId, 'app-a')
    t.is(configA.appName, 'App A')
    t.is(configA.icon, pathsA.iconPath)
    t.alike(await fs.readFile(pathsA.iconPath), PNG)
    t.is(configB.appId, 'app-b')
    t.ok(await exists(pathsB.configPath))
    t.ok(await exists(legacy.configPath))
    t.ok(fake.calls.some((args) => args[2] === 'hypernotification-helper-app-a.service'))
    t.ok(fake.calls.some((args) => args[2] === 'hypernotification-helper-app-b.service'))
    t.ok(fake.calls.some((args) => args[2] === service.UNIT_NAME))
    const unitA = await fs.readFile(pathsA.unitPath, 'utf8')
    t.ok(unitA.includes(service.quoteSystemdArg(pathsA.configPath)))

    const statusA = await service.getHelperStatus({ env, appId: 'app-a', runSystemctl: fake.run })
    t.is(statusA.appId, 'app-a')
    t.is(statusA.appName, 'App A')
    t.is(statusA.identity, 'custom')

    const stopA = await service.stopHelper({ env, appId: 'app-a', runSystemctl: fake.run })
    t.is(stopA.stopped, true)
    t.is(await exists(pathsB.unitPath), true)
    t.is(await exists(legacy.unitPath), true)

    const markerA = path.join(pathsA.storage, 'keep-a')
    const markerB = path.join(pathsB.storage, 'keep-b')
    await fs.writeFile(markerA, 'a')
    await fs.writeFile(markerB, 'b')
    const removedA = await service.uninstallHelper({ env, appId: 'app-a', runSystemctl: fake.run })
    t.is(removedA.appId, 'app-a')
    t.is(await exists(pathsA.configPath), false)
    t.is(await exists(pathsA.unitPath), false)
    t.is(await exists(pathsA.iconPath), false)
    t.is(await exists(markerA), true)
    t.is(await exists(pathsB.configPath), true)
    t.is(await exists(pathsB.unitPath), true)
    t.is(await exists(pathsB.iconPath), true)
    t.is(await exists(markerB), true)
    t.is(await exists(legacy.configPath), true)

    const purgedB = await service.uninstallHelper({ env, appId: 'app-b', purge: true, runSystemctl: fake.run })
    t.is(purgedB.purgedStorage, true)
    t.is(await exists(markerB), false)
    t.is(await exists(markerA), true)

    t.is(await expectCode(service.installHelper(
      { key: KEY, appId: 'app-a', icon: 'relative.png' },
      { env, runSystemctl: fakeSystemctl().run }
    ), 'INVALID_ICON'), null)
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: Linux notify-send uses app name and copied icon only when configured', async function (t) {
  const notification = { type: 'message', title: 'Title', body: 'Body', priority: 'normal' }

  const legacyCalls = []
  const legacy = notifier.createNotifier({
    spawn: (command, args, options) => {
      legacyCalls.push({ command, args, options })
      const child = new EventEmitter()
      process.nextTick(() => child.emit('close', 0))
      return child
    }
  })
  await legacy.notify(notification)
  t.alike(legacyCalls[0].args, [
    '--app-name=Hypernotification',
    '--urgency=normal',
    '--',
    'Title',
    'Body'
  ])

  const calls = []
  const custom = notifier.createNotifier({
    spawn: (command, args, options) => {
      calls.push({ command, args, options })
      const child = new EventEmitter()
      process.nextTick(() => child.emit('close', 0))
      return child
    },
    appName: 'Build App',
    icon: '/tmp/icon.png'
  })
  await custom.notify({ ...notification, priority: 'high' })
  t.alike(calls[0].args, [
    '--app-name=Build App',
    '--icon=/tmp/icon.png',
    '--urgency=critical',
    '--',
    'Title',
    'Body'
  ])
  t.ok(calls[0].options && calls[0].options.shell !== true)
})

test('helper-identity: CLI forwards app-id for install/stop/status/uninstall and prints identity status', async function (t) {
  const dir = await makeTempDir('hn-id-cli-')
  const state = createWinRegistryState()
  const runner = fakeWinRunner(state)
  const spawner = fakeSpawn(4242)
  const icon = await writePng(path.join(dir, 'icon.png'))
  const paths = makeWinPaths(dir, 'app-a')
  const out = []
  const options = {
    platform: 'win32',
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn,
    isProcessRunning: () => true,
    stdout: (line) => out.push(line),
    stderr: () => {}
  }

  try {
    const install = await runCli([
      'install', '--key', KEY, '--app-id', 'app-a', '--app-name', 'App A', '--icon', icon
    ], options)
    t.is(install.appId, 'app-a')
    t.is(state.identity.has(paths.identityRegistryKey), true)

    out.length = 0
    const status = await runCli(['status', '--app-id', 'app-a'], options)
    t.is(status.appId, 'app-a')
    const text = out.join('\n')
    t.ok(text.includes('app: app-a'))
    t.ok(text.includes('app name: App A'))
    t.ok(text.includes('identity: custom'))
    t.is(text.includes(KEY), false)

    const stop = await runCli(['stop', '--app-id', 'app-a'], options)
    t.is(stop.stopped, true)
    const uninstall = await runCli(['uninstall', '--app-id', 'app-a'], options)
    t.is(uninstall.appId, 'app-a')
    t.is(state.identity.has(paths.identityRegistryKey), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-identity: daemon passes config identity fields to platform notifier and keeps legacy options unchanged', async function (t) {
  const { startHelper } = require('../helper/daemon')
  const Hypernotification = require('..')
  const { createTestnet, waitFor } = require('./helpers/testnet')
  const net = await createTestnet()
  const dir = await makeTempDir('hypernotification-identity-daemon-')
  const sender = new Hypernotification(path.join(dir, 'sender'), { dht: net.createNode() })
  let helper = null

  try {
    await sender.ready()
    await sender.listen()
    const icon = await writePng(path.join(dir, 'icon.png'))

    let notifierOptions = null
    const popups = []
    const fakeAdapter = {
      platform: 'win32',
      createNotifier (options) {
        notifierOptions = options
        return { notify: async (notification) => { popups.push(notification) } }
      }
    }
    const config = {
      v: 1,
      key: sender.key,
      storage: path.join(dir, 'helper-a'),
      appId: 'app-a',
      appName: 'App A',
      icon
    }
    helper = await startHelper(config, {
      createDht: () => net.createNode(),
      adapter: fakeAdapter,
      logger: { info: () => {}, warn: () => {}, error: () => {} }
    })

    t.is(notifierOptions.appId, 'app-a')
    t.is(notifierOptions.appName, 'App A')
    t.is(notifierOptions.icon, icon)
    const sent = await sender.send({ type: 'message', title: 'Identity popup', body: 'body' })
    await waitFor(() => popups.length === 1, { message: 'identity adapter popup' })
    t.is(popups[0].id, sent.id)

    await helper.close()
    helper = null

    let legacyOptions = null
    helper = await startHelper({
      v: 1,
      key: sender.key,
      storage: path.join(dir, 'helper-legacy')
    }, {
      createDht: () => net.createNode(),
      adapter: {
        platform: 'win32',
        createNotifier (options) {
          legacyOptions = options
          return { notify: async () => {} }
        }
      },
      logger: { info: () => {}, warn: () => {}, error: () => {} }
    })
    t.is(Object.prototype.hasOwnProperty.call(legacyOptions, 'appId'), false)
    t.is(Object.prototype.hasOwnProperty.call(legacyOptions, 'appName'), false)
    t.is(Object.prototype.hasOwnProperty.call(legacyOptions, 'icon'), false)
  } finally {
    if (helper) await helper.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('helper-identity: package exposes a runnable helper CLI bin entry', async function (t) {
  const pkg = require('../package.json')
  t.is(pkg.bin && pkg.bin['hypernotification-helper'], './helper/cli.js')
  const source = await fs.readFile(path.resolve(__dirname, '..', 'helper', 'cli.js'), 'utf8')
  t.ok(source.startsWith('#!/usr/bin/env node\n'), 'CLI has a node shebang')
})
