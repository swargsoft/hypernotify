const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const {
  SERVICE_NAME,
  UNIT_NAME,
  resolveHelperPaths,
  buildServiceUnit,
  createSystemctlRunner,
  installHelper,
  stopHelper,
  getHelperStatus,
  uninstallHelper
} = require('../helper/service')
const { parseCliArgs, runCli } = require('../helper/cli')
const { makeTempDir, removeDir } = require('./helpers/temp')

const KEY = 'a'.repeat(64)
const KEY2 = 'b'.repeat(64)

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

function fakeSystemctl (handler) {
  const calls = []
  const run = async (args) => {
    calls.push([...args])
    if (handler) return handler(args, calls)
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, run }
}

async function exists (filePath) {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

function quoteSystemdArg (value) {
  const escaped = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%')
    .replace(/\$/g, '$$$$')
  return '"' + escaped + '"'
}

async function assertConfigMode (t, filePath) {
  const stat = await fs.stat(filePath)
  if (process.platform === 'win32') {
    // Node maps chmod on Windows to the read-only attribute; profile ACLs provide per-user
    // isolation, so exact POSIX permission bits are not available.
    t.ok(stat.isFile(), 'config exists as a file')
    t.ok((stat.mode & 0o200) !== 0, 'config remains owner-writable')
  } else {
    t.is(stat.mode & 0o777, 0o600)
  }
}

test('helper-service: resolves XDG paths, HOME defaults and isolated helper home', function (t) {
  const home = path.resolve('/home/alice')
  const defaults = resolveHelperPaths({
    env: { HOME: '/home/alice', HYPERNOTIFICATION_HELPER_HOME: '' }
  })
  t.is(defaults.configPath, path.join(home, '.config', 'hypernotification-helper', 'config.json'))
  t.is(defaults.storage, path.join(home, '.local', 'share', 'hypernotification-helper', 'receiver'))
  t.is(defaults.unitPath, path.join(home, '.config', 'systemd', 'user', 'hypernotification-helper.service'))

  const xdgConfig = path.resolve('/xdg/config')
  const xdgData = path.resolve('/xdg/data')
  const xdg = resolveHelperPaths({
    env: {
      HOME: '/home/alice',
      XDG_CONFIG_HOME: '/xdg/config',
      XDG_DATA_HOME: '/xdg/data'
    }
  })
  t.is(xdg.configPath, path.join(xdgConfig, 'hypernotification-helper', 'config.json'))
  t.is(xdg.storage, path.join(xdgData, 'hypernotification-helper', 'receiver'))
  t.is(xdg.unitPath, path.join(xdgConfig, 'systemd', 'user', 'hypernotification-helper.service'))

  const isolatedHome = path.resolve('/tmp/isolated-helper-home')
  const isolated = resolveHelperPaths({
    env: {
      HOME: '/home/alice',
      XDG_CONFIG_HOME: '/should/not/use',
      XDG_DATA_HOME: '/should/not/use',
      HYPERNOTIFICATION_HELPER_HOME: '/tmp/isolated-helper-home'
    }
  })
  t.is(isolated.configPath, path.join(isolatedHome, '.config', 'hypernotification-helper', 'config.json'))
  t.is(isolated.storage, path.join(isolatedHome, '.local', 'share', 'hypernotification-helper', 'receiver'))
  t.is(isolated.unitPath, path.join(isolatedHome, '.config', 'systemd', 'user', 'hypernotification-helper.service'))
})

test('helper-service: builds a systemd user unit with quoted absolute ExecStart and login target', function (t) {
  const unit = buildServiceUnit({
    nodePath: '/opt/my node/bin/node',
    daemonPath: '/tmp/my app/helper/daemon.js',
    configPath: '/tmp/my config/config.json'
  })

  t.ok(unit.includes(
    'ExecStart="/opt/my node/bin/node" "/tmp/my app/helper/daemon.js" --config "/tmp/my config/config.json"'
  ))
  t.ok(unit.includes('WantedBy=default.target'))
  t.ok(unit.includes('[Service]'))
  t.ok(unit.includes('Type=simple'))

  t.is(
    expectThrowCode(() => buildServiceUnit({
      nodePath: 'node',
      daemonPath: '/tmp/helper/daemon.js',
      configPath: '/tmp/config.json'
    }), 'INVALID_SERVICE_OPTIONS'),
    null
  )
  t.is(
    expectThrowCode(() => buildServiceUnit({
      nodePath: '/usr/bin/node',
      daemonPath: '/tmp/helper/daemon.js',
      configPath: '/tmp/bad\nconfig.json'
    }), 'INVALID_SERVICE_OPTIONS'),
    null
  )
})

test('helper-service: default systemctl runner normalizes exit codes and rejects spawn errors', async function (t) {
  const calls = []
  const runner = createSystemctlRunner({
    env: {},
    execFile: (command, args, options, callback) => {
      calls.push({ command, args, options })
      callback(Object.assign(new Error('exit 3'), { code: 3 }), 'inactive\n', '')
    }
  })

  const result = await runner(['--user', 'is-active', UNIT_NAME])
  t.is(result.code, 3)
  t.is(result.stdout, 'inactive\n')
  t.is(calls.length, 1)
  t.is(calls[0].command, 'systemctl')
  t.alike(calls[0].args, ['--user', 'is-active', UNIT_NAME])
  t.is(calls[0].options.shell, undefined)

  const missing = createSystemctlRunner({
    env: {},
    execFile: (command, args, options, callback) => {
      callback(Object.assign(new Error('not found'), { code: 'ENOENT' }), '', '')
    }
  })
  let error = null
  try {
    await missing(['--user', 'status', UNIT_NAME])
  } catch (err) {
    error = err
  }
  t.is(error && error.code, 'ENOENT')
})

test('helper-service: install writes 0600 config, creates storage, writes unit and runs systemctl', async function (t) {
  const dir = await makeTempDir('hypernotification-service-install-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env })
  const fake = fakeSystemctl()

  try {
    const result = await installHelper({
      key: KEY.toUpperCase(),
      types: ['message', 'build.finished', 'message'],
      appStorage: path.join(dir, 'app-receiver')
    }, { env, runSystemctl: fake.run })

    const raw = await fs.readFile(paths.configPath, 'utf8')
    const config = JSON.parse(raw)
    t.alike(config, {
      v: 1,
      key: KEY,
      types: ['message', 'build.finished'],
      storage: paths.storage,
      appStorage: path.join(dir, 'app-receiver')
    })

    await assertConfigMode(t, paths.configPath)
    const storageStat = await fs.stat(paths.storage)
    t.ok(storageStat.isDirectory(), 'helper storage directory was created')
    t.ok(await exists(paths.configPath))
    t.ok(await exists(paths.unitPath))

    const unit = await fs.readFile(paths.unitPath, 'utf8')
    t.ok(unit.includes(
      'ExecStart=' +
      quoteSystemdArg(process.execPath) + ' ' +
      quoteSystemdArg(path.resolve(__dirname, '../helper/daemon.js')) +
      ' --config ' + quoteSystemdArg(paths.configPath)
    ))
    t.ok(unit.includes('WantedBy=default.target'))

    t.alike(fake.calls, [
      ['--user', 'daemon-reload'],
      ['--user', 'enable', UNIT_NAME],
      ['--user', 'start', UNIT_NAME]
    ])

    t.is(result.keySummary, KEY.slice(0, 12) + '...' + KEY.slice(-4))
    t.is(result.storage, paths.storage)
    t.is(result.configPath, paths.configPath)
    t.is(result.unitPath, paths.unitPath)
    t.is(result.service, SERVICE_NAME)
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: install validates input and storage conflicts before touching files or systemctl', async function (t) {
  const dir = await makeTempDir('hypernotification-service-invalid-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env })

  try {
    const badInputs = [
      [{}, 'INVALID_HELPER_CONFIG'],
      [{ key: 'short' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, types: 'message' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, appStorage: 'relative/app' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, appStorage: paths.storage }, 'HELPER_STORAGE_CONFLICT'],
      [{ key: KEY, appStorage: path.join(paths.storage, 'nested') }, 'HELPER_STORAGE_CONFLICT'],
      [{ key: KEY, appStorage: path.dirname(paths.storage) }, 'HELPER_STORAGE_CONFLICT']
    ]

    for (const [input, code] of badInputs) {
      const fake = fakeSystemctl()
      t.is(await expectCode(installHelper(input, { env, runSystemctl: fake.run }), code), null)
      t.is(fake.calls.length, 0, 'no systemctl calls for invalid config')
    }

    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.unitPath), false)
    t.is(await exists(paths.storage), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: reinstall updates config with mode 0600 and restarts an existing unit', async function (t) {
  const dir = await makeTempDir('hypernotification-service-reinstall-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env })
  const fake = fakeSystemctl()

  try {
    await installHelper({ key: KEY, types: ['message'] }, { env, runSystemctl: fake.run })
    fake.calls.length = 0

    const result = await installHelper({ key: KEY2, types: [] }, { env, runSystemctl: fake.run })
    t.is(result.keySummary, KEY2.slice(0, 12) + '...' + KEY2.slice(-4))

    const config = JSON.parse(await fs.readFile(paths.configPath, 'utf8'))
    t.is(config.key, KEY2)
    t.alike(config.types, [])
    await assertConfigMode(t, paths.configPath)

    t.alike(fake.calls, [
      ['--user', 'daemon-reload'],
      ['--user', 'enable', UNIT_NAME],
      ['--user', 'restart', UNIT_NAME]
    ])
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: status reports not-installed, active and inactive without printing the full key', async function (t) {
  const dir = await makeTempDir('hypernotification-service-status-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }

  try {
    const missingFake = fakeSystemctl()
    const before = await getHelperStatus({ env, runSystemctl: missingFake.run })
    t.is(before.state, 'not-installed')
    t.is(before.installed, false)
    t.is(before.keySummary, null)
    t.is(missingFake.calls.length, 0)

    await installHelper({ key: KEY, types: ['message'] }, { env, runSystemctl: fakeSystemctl().run })

    const activeFake = fakeSystemctl((args) => {
      if (args[1] === 'is-active') return { code: 0, stdout: 'active\n', stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    })
    const active = await getHelperStatus({ env, runSystemctl: activeFake.run })
    t.is(active.state, 'active')
    t.is(active.installed, true)
    t.is(active.keySummary, KEY.slice(0, 12) + '...' + KEY.slice(-4))
    t.is(active.storage, resolveHelperPaths({ env }).storage)
    t.alike(active.types, ['message'])
    t.alike(activeFake.calls, [['--user', 'is-active', UNIT_NAME]])
    t.is(JSON.stringify(active).includes(KEY), false, 'status object does not expose the full key')

    const inactiveFake = fakeSystemctl((args) => {
      if (args[1] === 'is-active') return { code: 3, stdout: 'inactive\n', stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    })
    const inactive = await getHelperStatus({ env, runSystemctl: inactiveFake.run })
    t.is(inactive.state, 'inactive')

    const brokenFake = fakeSystemctl(() => {
      throw new Error('systemctl unavailable')
    })
    const broken = await getHelperStatus({ env, runSystemctl: brokenFake.run })
    t.is(broken.state, 'inactive')
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: stop is idempotent and preserves config and storage', async function (t) {
  const dir = await makeTempDir('hypernotification-service-stop-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env })
  const fake = fakeSystemctl()

  try {
    const notInstalled = await stopHelper({ env, runSystemctl: fake.run })
    t.is(notInstalled.stopped, false)
    t.is(notInstalled.state, 'not-installed')
    t.is(fake.calls.length, 0)

    await installHelper({ key: KEY }, { env, runSystemctl: fake.run })
    fake.calls.length = 0

    const first = await stopHelper({ env, runSystemctl: fake.run })
    t.is(first.stopped, true)
    t.is(first.state, 'inactive')
    t.alike(fake.calls, [['--user', 'stop', UNIT_NAME]])

    const second = await stopHelper({ env, runSystemctl: fake.run })
    t.is(second.stopped, true)
    t.alike(fake.calls, [
      ['--user', 'stop', UNIT_NAME],
      ['--user', 'stop', UNIT_NAME]
    ])

    t.ok(await exists(paths.configPath))
    t.ok(await exists(paths.unitPath))
    t.ok(await exists(paths.storage))
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: uninstall removes service and config, preserves storage, and purges only on request', async function (t) {
  const dir = await makeTempDir('hypernotification-service-uninstall-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env })

  try {
    const fake = fakeSystemctl()
    await installHelper({ key: KEY }, { env, runSystemctl: fake.run })
    const marker = path.join(paths.storage, 'keep-me')
    await fs.writeFile(marker, 'data')
    fake.calls.length = 0

    const first = await uninstallHelper({ env, runSystemctl: fake.run })
    t.is(first.removedUnit, true)
    t.is(first.removedConfig, true)
    t.is(first.purgedStorage, false)
    t.alike(fake.calls, [
      ['--user', 'stop', UNIT_NAME],
      ['--user', 'disable', UNIT_NAME],
      ['--user', 'daemon-reload']
    ])
    t.is(await exists(paths.unitPath), false)
    t.is(await exists(paths.configPath), false)
    t.is(await exists(marker), true, 'storage was preserved')

    fake.calls.length = 0
    const second = await uninstallHelper({ env, runSystemctl: fake.run, purge: false })
    t.is(second.removedUnit, false)
    t.is(second.removedConfig, false)
    t.is(second.purgedStorage, false)
    t.is(fake.calls.length, 0, 'second uninstall is a safe no-op')
    t.is(await exists(marker), true)

    const purgeFake = fakeSystemctl()
    await installHelper({ key: KEY }, { env, runSystemctl: purgeFake.run })
    const marker2 = path.join(paths.storage, 'purge-me')
    await fs.writeFile(marker2, 'data')
    purgeFake.calls.length = 0

    const purged = await uninstallHelper({ env, runSystemctl: purgeFake.run, purge: true })
    t.is(purged.removedUnit, true)
    t.is(purged.removedConfig, true)
    t.is(purged.purgedStorage, true)
    t.is(purged.storagePreserved, false)
    t.is(await exists(paths.storage), false)
    t.alike(purgeFake.calls, [
      ['--user', 'stop', UNIT_NAME],
      ['--user', 'disable', UNIT_NAME],
      ['--user', 'daemon-reload']
    ])

    const missingFake = fakeSystemctl()
    const missing = await uninstallHelper({ env, runSystemctl: missingFake.run })
    t.is(missing.removedUnit, false)
    t.is(missing.removedConfig, false)
    t.is(missingFake.calls.length, 0)
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: systemctl failures reject install and stop with SERVICE_COMMAND_FAILED', async function (t) {
  const dir = await makeTempDir('hypernotification-service-fail-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }

  try {
    const failing = fakeSystemctl(() => ({ code: 1, stdout: '', stderr: 'denied' }))
    t.is(await expectCode(installHelper({ key: KEY }, { env, runSystemctl: failing.run }), 'SERVICE_COMMAND_FAILED'), null)

    const dir2 = await makeTempDir('hypernotification-service-fail-stop-')
    try {
      const env2 = { HYPERNOTIFICATION_HELPER_HOME: dir2 }
      await installHelper({ key: KEY }, { env: env2, runSystemctl: fakeSystemctl().run })
      const failStop = fakeSystemctl((args) => {
        if (args[1] === 'stop') return { code: 1, stdout: '', stderr: 'stop failed' }
        return { code: 0, stdout: '', stderr: '' }
      })
      t.is(await expectCode(stopHelper({ env: env2, runSystemctl: failStop.run }), 'SERVICE_COMMAND_FAILED'), null)
    } finally {
      await removeDir(dir2)
    }
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: CLI parses commands and flags strictly', function (t) {
  const install = parseCliArgs([
    'install',
    '--key', KEY,
    '--types=building,message',
    '--app-storage', '/tmp/app storage'
  ])
  t.alike(install, {
    command: 'install',
    key: KEY,
    types: ['building', 'message'],
    appStorage: '/tmp/app storage'
  })

  t.alike(parseCliArgs(['install', '--key', KEY, '--types', '']), {
    command: 'install',
    key: KEY,
    types: [],
    appStorage: null
  })
  t.alike(parseCliArgs(['stop']), { command: 'stop' })
  t.alike(parseCliArgs(['status']), { command: 'status' })
  t.alike(parseCliArgs(['uninstall', '--purge']), { command: 'uninstall', purge: true })
  t.alike(parseCliArgs(['uninstall']), { command: 'uninstall', purge: false })
  t.is(parseCliArgs(['help']).command, 'help')
  t.is(parseCliArgs(['--help']).command, 'help')

  const bad = [
    [],
    ['nope'],
    ['install'],
    ['install', '--key'],
    ['install', '--key', KEY, '--unknown', 'x'],
    ['install', '--key', KEY, '--types', 'a,,b'],
    ['install', '--key', KEY, '--types', 'a', '--types', 'b'],
    ['install', '--key', KEY, 'extra'],
    ['stop', '--now'],
    ['status', '--json'],
    ['uninstall', '--force']
  ]

  for (const args of bad) {
    t.is(
      expectThrowCode(() => parseCliArgs(args), 'INVALID_CLI_ARGS'),
      null,
      JSON.stringify(args)
    )
  }
})

test('helper-service: CLI install/status/uninstall output avoids the full key and uses injected systemctl', async function (t) {
  const dir = await makeTempDir('hypernotification-service-cli-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env })
  const fake = fakeSystemctl((args) => {
    if (args[1] === 'is-active') return { code: 0, stdout: 'active\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  })
  const out = []
  const err = []
  const options = {
    platform: 'linux',
    env,
    runSystemctl: fake.run,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line)
  }

  try {
    const install = await runCli(['install', '--key', KEY, '--types', 'message,build.finished'], options)
    t.is(install.storage, paths.storage)
    t.ok(out.join('\n').includes('Installed hypernotification helper.'))
    t.ok(out.join('\n').includes(paths.configPath))
    t.is(out.join('\n').includes(KEY), false)
    t.is(err.length, 0)

    out.length = 0
    const status = await runCli(['status'], options)
    t.is(status.state, 'active')
    const statusText = out.join('\n')
    t.ok(statusText.includes('state: active'))
    t.ok(statusText.includes('key: ' + KEY.slice(0, 12) + '...' + KEY.slice(-4)))
    t.ok(statusText.includes('storage: ' + paths.storage))
    t.ok(statusText.includes('types: message,build.finished'))
    t.is(statusText.includes(KEY), false)
    t.is(err.length, 0)

    out.length = 0
    fake.calls.length = 0
    const uninstall = await runCli(['uninstall'], options)
    t.is(uninstall.removedUnit, true)
    t.ok(out.join('\n').includes('Uninstalled hypernotification helper.'))
    t.ok(out.join('\n').includes('(preserved)'))
    t.is(out.join('\n').includes(KEY), false)
    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.unitPath), false)
    t.is(await exists(paths.storage), true)

    const out2 = []
    const err2 = []
    const badOptions = {
      platform: 'linux',
      env,
      runSystemctl: fake.run,
      stdout: (line) => out2.push(line),
      stderr: (line) => err2.push(line)
    }
    t.is(await expectCode(runCli(['install'], badOptions), 'INVALID_CLI_ARGS'), null)
    t.is(out2.length, 0)
    t.is(err2.length, 0)
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: CLI main can report status without touching systemd when not installed', async function (t) {
  const dir = await makeTempDir('hypernotification-service-cli-process-')
  try {
    const { execFile } = require('node:child_process')
    // Keep this Linux-service test on the Linux adapter even when the suite runs on Windows,
    // so it never invokes the real Windows registry or other host OS commands.
    const preload = path.join(dir, 'force-linux-platform.js')
    await fs.writeFile(preload, "Object.defineProperty(process, 'platform', { value: 'linux' })\n")
    const result = await new Promise((resolve) => {
      execFile(process.execPath, [
        '--require',
        preload,
        path.resolve(__dirname, '../helper/cli.js'),
        'status'
      ], {
        env: { ...process.env, HYPERNOTIFICATION_HELPER_HOME: dir, PATH: '' },
        encoding: 'utf8'
      }, (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
      })
    })

    t.is(result.code, 0, 'status exits successfully')
    t.ok(result.stdout.includes('state: not-installed'))
    t.is(result.stderr, '')
  } finally {
    await removeDir(dir)
  }
})

test('helper-service: failed systemctl install rolls back config, icon and unit files', async function (t) {
  const dir = await makeTempDir('hypernotification-service-rollback-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = resolveHelperPaths({ env, appId: 'rollback-app' })
  const iconA = path.join(dir, 'a.png')
  const iconB = path.join(dir, 'b.png')
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('rollback-png-a', 'utf8')
  ])
  const pngB = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('rollback-png-b', 'utf8')
  ])
  await fs.writeFile(iconA, png)
  await fs.writeFile(iconB, pngB)

  try {
    for (const failOn of ['daemon-reload', 'enable', 'start']) {
      let failed = false
      const failing = fakeSystemctl((args) => {
        if (!failed && args[1] === failOn) {
          failed = true
          return { code: 1, stdout: '', stderr: 'systemctl denied' }
        }
        return { code: 0, stdout: '', stderr: '' }
      })
      t.is(
        await expectCode(installHelper({
          key: KEY,
          appId: 'rollback-app',
          appName: 'Rollback App',
          icon: iconA
        }, { env, runSystemctl: failing.run }), 'SERVICE_COMMAND_FAILED'),
        null,
        'fails on ' + failOn
      )
      t.is(await exists(paths.configPath), false, 'no config left after failure on ' + failOn)
      t.is(await exists(paths.unitPath), false, 'no unit left after failure on ' + failOn)
      t.is(await exists(paths.iconPath), false, 'no icon left after failure on ' + failOn)
    }

    const ok = fakeSystemctl()
    await installHelper({
      key: KEY,
      appId: 'rollback-app',
      appName: 'Rollback App',
      icon: iconA
    }, { env, runSystemctl: ok.run })
    const originalConfig = await fs.readFile(paths.configPath, 'utf8')
    const originalUnit = await fs.readFile(paths.unitPath, 'utf8')

    let reinstallFailed = false
    const failRestart = fakeSystemctl((args) => {
      if (!reinstallFailed && args[1] === 'restart') {
        reinstallFailed = true
        return { code: 1, stdout: '', stderr: 'restart denied' }
      }
      return { code: 0, stdout: '', stderr: '' }
    })
    t.is(
      await expectCode(installHelper({
        key: KEY2,
        appId: 'rollback-app',
        appName: 'Rollback App 2',
        icon: iconB
      }, { env, runSystemctl: failRestart.run }), 'SERVICE_COMMAND_FAILED'),
      null
    )
    t.is(await fs.readFile(paths.configPath, 'utf8'), originalConfig, 'previous config restored')
    t.is(await fs.readFile(paths.unitPath, 'utf8'), originalUnit, 'previous unit restored')
    t.alike(await fs.readFile(paths.iconPath), png, 'previous icon restored')
  } finally {
    await removeDir(dir)
  }
})
