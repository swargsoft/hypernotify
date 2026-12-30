const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const darwin = require('../helper/platform/darwin')
const helperApi = require('../helper')
const { parseCliArgs, runCli } = require('../helper/cli')
const { getPlatformAdapter } = require('../helper/platform')
const { makeTempDir, removeDir } = require('./helpers/temp')

const KEY = 'a'.repeat(64)
const KEY2 = 'b'.repeat(64)
const UID = 501
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('hypernotification-macos-test-png', 'utf8')
])
const PNG2 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('hypernotification-macos-test-png-2', 'utf8')
])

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

function fakeLogger () {
  const logs = { info: [], warn: [], error: [] }
  return {
    logs,
    info: (...args) => logs.info.push(args.join(' ')),
    warn: (...args) => logs.warn.push(args.join(' ')),
    error: (...args) => logs.error.push(args.join(' '))
  }
}

function fakeSpawn ({ code = 0, error = null, stderr = '', stdout = '' } = {}) {
  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    process.nextTick(() => {
      if (error) {
        child.emit('error', error)
        return
      }
      if (stderr) child.stderr.emit('data', Buffer.from(stderr))
      if (stdout) child.stdout.emit('data', Buffer.from(stdout))
      child.emit('close', code)
    })
    return child
  }
  return { calls, spawn }
}

function fakeLaunchctl (handler = null, initialLoaded = []) {
  const calls = []
  const loaded = new Set(initialLoaded)
  const runCommand = async (command, args) => {
    calls.push({ command, args })
    if (handler) {
      const override = handler({ command, args, loaded, calls })
      if (override) return override
    }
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
      if (loaded.has(args[1])) {
        return { code: 0, stdout: '\tstate = running\n\tpid = 4242\n', stderr: '' }
      }
      return { code: 113, stdout: '', stderr: 'Could not find service' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, loaded, runCommand }
}

test('helper-macos: resolves isolated user-profile paths and LaunchAgent labels', function (t) {
  const env = { HYPERNOTIFICATION_HELPER_HOME: '/tmp/mac-helper-home' }
  const legacy = darwin.resolveHelperPaths({ env })
  t.is(legacy.home, '/tmp/mac-helper-home')
  t.is(legacy.configPath, '/tmp/mac-helper-home/Library/Application Support/hypernotification-helper/config.json')
  t.is(legacy.storage, '/tmp/mac-helper-home/Library/Application Support/hypernotification-helper/receiver')
  t.is(legacy.iconPath, '/tmp/mac-helper-home/Library/Application Support/hypernotification-helper/icon.png')
  t.is(legacy.label, 'hypernotification-helper')
  t.is(legacy.plistPath, '/tmp/mac-helper-home/Library/LaunchAgents/hypernotification-helper.plist')
  t.is(legacy.appId, null)

  const named = darwin.resolveHelperPaths({ env, appId: 'app-a' })
  t.is(named.configPath, '/tmp/mac-helper-home/Library/Application Support/hypernotification-helper/apps/app-a/config.json')
  t.is(named.storage, '/tmp/mac-helper-home/Library/Application Support/hypernotification-helper/apps/app-a/receiver')
  t.is(named.iconPath, '/tmp/mac-helper-home/Library/Application Support/hypernotification-helper/apps/app-a/icon.png')
  t.is(named.label, 'hypernotification-helper-app-a')
  t.is(named.plistPath, '/tmp/mac-helper-home/Library/LaunchAgents/hypernotification-helper-app-a.plist')
  t.is(named.appId, 'app-a')
  t.not(named.configPath, legacy.configPath)
  t.not(named.plistPath, legacy.plistPath)
  t.not(named.storage, legacy.storage)

  t.is(expectThrowCode(() => darwin.resolveHelperPaths({ env, appId: '../bad' }), 'INVALID_APP_ID'), null)
})

test('helper-macos: builds valid LaunchAgent plist XML with escaped paths and RunAtLoad', function (t) {
  const plist = darwin.buildLaunchAgentPlist({
    label: 'hypernotification-helper-app-a',
    nodePath: '/Applications/My & Co/node',
    daemonPath: '/Users/Alice/Library/Application Support/hypernotification-helper/daemon.js',
    configPath: '/Users/Alice/Library/Application Support/hypernotification-helper/apps/app-a/config.json',
    stdoutPath: '/Users/Alice/<out>.log',
    stderrPath: "/Users/Alice/it's.err.log"
  })

  t.ok(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>'))
  t.ok(plist.includes('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'))
  t.ok(plist.includes('<key>Label</key>'))
  t.ok(plist.includes('<string>hypernotification-helper-app-a</string>'))
  t.ok(plist.includes('<key>ProgramArguments</key>'))
  t.ok(plist.includes('<string>/Applications/My &amp; Co/node</string>'))
  t.ok(plist.includes('<string>/Users/Alice/Library/Application Support/hypernotification-helper/daemon.js</string>'))
  t.ok(plist.includes('<string>--config</string>'))
  t.ok(plist.includes('<key>RunAtLoad</key>'))
  t.ok(plist.includes('<true/>'))
  t.ok(plist.includes('<key>StandardOutPath</key>'))
  t.ok(plist.includes('<string>/Users/Alice/&lt;out&gt;.log</string>'))
  t.ok(plist.includes('<string>/Users/Alice/it&apos;s.err.log</string>'))

  t.is(expectThrowCode(() => darwin.buildLaunchAgentPlist({
    label: 'x',
    nodePath: 'relative/node',
    daemonPath: '/abs/daemon.js',
    configPath: '/abs/config.json'
  }), 'INVALID_SERVICE_OPTIONS'), null)
  t.is(expectThrowCode(() => darwin.buildLaunchAgentPlist({
    label: 'x',
    nodePath: '/abs/node\u0001',
    daemonPath: '/abs/daemon.js',
    configPath: '/abs/config.json'
  }), 'INVALID_SERVICE_OPTIONS'), null)
})

test('helper-macos: popup uses osascript display notification with env vars and no shell', async function (t) {
  const fake = fakeSpawn()
  const logger = fakeLogger()
  const notifier = darwin.createNotifier({
    spawn: fake.spawn,
    env: { HOME: '/Users/Alice' },
    appId: 'app-a',
    appName: 'Build App',
    icon: '/tmp/icon.png',
    logger
  })

  await notifier.notify({
    type: 'build.finished',
    title: '-Weird "quoted"\nUnicode ✓ title',
    body: 'Line 1\nLine 2 & \\ backslash --flag',
    priority: 'high'
  })

  t.is(fake.calls.length, 1)
  const call = fake.calls[0]
  t.is(call.command, '/usr/bin/osascript')
  t.ok(call.args.includes('-e'))
  t.is(call.options.shell, false)
  t.is(call.options.env.HOME, '/Users/Alice')
  t.is(call.options.env.HYPERNOTIFICATION_POPUP_TITLE, '-Weird "quoted"\nUnicode ✓ title')
  t.is(call.options.env.HYPERNOTIFICATION_POPUP_BODY, 'Line 1\nLine 2 & \\ backslash --flag')
  t.is(call.options.env.HYPERNOTIFICATION_POPUP_SUBTITLE, 'Build App')

  const script = call.args.filter((arg, index) => index > 0 && arg !== '-e')
  t.ok(script.some((line) => line.includes('system attribute "HYPERNOTIFICATION_POPUP_BODY"')))
  t.ok(script.some((line) => line.includes('display notification hnBody with title hnTitle subtitle hnSubtitle')))
  t.is(script.some((line) => line.includes('Weird')), false, 'notification text is never interpolated into AppleScript source')
  t.is(script.some((line) => line.includes('sound name')), false)
  t.ok(logger.logs.info.some((line) => line.includes('senderNameIcon=unsupported')))
})

test('helper-macos: legacy popup omits subtitle and falls back to type for empty body', async function (t) {
  const fake = fakeSpawn()
  const notifier = darwin.createNotifier({ spawn: fake.spawn, env: {} })
  await notifier.notify({ type: 'message', title: 'Title', body: '', priority: 'normal' })
  t.is(fake.calls[0].options.env.HYPERNOTIFICATION_POPUP_BODY, 'message')
  t.is(fake.calls[0].options.env.HYPERNOTIFICATION_POPUP_SUBTITLE, '')

  const empty = fakeSpawn()
  await darwin.createNotifier({ spawn: empty.spawn, env: {} }).notify({ type: 'message', body: 'Only body' })
  t.is(empty.calls[0].options.env.HYPERNOTIFICATION_POPUP_TITLE, 'Hypernotification')
  t.is(empty.calls[0].options.env.HYPERNOTIFICATION_POPUP_BODY, 'Only body')
})

test('helper-macos: popup reports spawn and non-zero exit failures as NOTIFY_FAILED', async function (t) {
  const spawnError = new Error('ENOENT')
  const failedSpawn = fakeSpawn({ error: spawnError })
  const logger = fakeLogger()
  let error = await catchError(
    darwin.createNotifier({ spawn: failedSpawn.spawn, logger }).notify({ title: 'T', body: 'B' })
  )
  t.is(error && error.code, 'NOTIFY_FAILED')
  t.is(error && error.cause, spawnError)
  t.ok(logger.logs.error.some((line) => line.includes('ENOENT')))

  const failedExit = fakeSpawn({ code: 1, stderr: 'osascript: execution error' })
  error = await catchError(
    darwin.createNotifier({ spawn: failedExit.spawn, logger }).notify({ title: 'T', body: 'B' })
  )
  t.is(error && error.code, 'NOTIFY_FAILED')
  t.ok(error && error.message.includes('osascript: execution error'))
  t.ok(logger.logs.error.some((line) => line.includes('osascript: execution error')))

  const noisyOk = fakeSpawn({ code: 0, stderr: 'warning text' })
  await darwin.createNotifier({ spawn: noisyOk.spawn, logger }).notify({ title: 'T', body: 'B' })
  t.ok(logger.logs.error.some((line) => line.includes('warning text')))
})

test('helper-macos: install writes 0600 config/plist, creates storage, copies icon and bootstraps LaunchAgent', async function (t) {
  const dir = await makeTempDir('hypernotification-macos-install-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = darwin.resolveHelperPaths({ env, appId: 'app-a' })
  const icon = path.join(dir, 'source-icon.png')
  await fs.writeFile(icon, PNG)
  const fake = fakeLaunchctl()

  try {
    const result = await darwin.installHelper({
      key: KEY.toUpperCase(),
      types: ['message', 'build.finished', 'message'],
      appStorage: path.join(dir, 'app-receiver'),
      appId: 'app-a',
      appName: 'Build App',
      icon
    }, { env, uid: UID, runCommand: fake.runCommand, nodePath: '/usr/local/bin/node', daemonPath: '/opt/hn/daemon.js' })

    const config = JSON.parse(await fs.readFile(paths.configPath, 'utf8'))
    t.alike(config, {
      v: 1,
      key: KEY,
      types: ['message', 'build.finished'],
      storage: paths.storage,
      appStorage: path.join(dir, 'app-receiver'),
      appId: 'app-a',
      appName: 'Build App',
      icon: paths.iconPath
    })
    t.is((await fs.stat(paths.configPath)).mode & 0o777, 0o600)
    t.is((await fs.stat(paths.plistPath)).mode & 0o777, 0o600)
    t.is((await fs.stat(paths.iconPath)).mode & 0o777, 0o600)
    t.alike(await fs.readFile(paths.iconPath), PNG)
    t.ok((await fs.stat(paths.storage)).isDirectory())
    t.is(result.appId, 'app-a')
    t.is(result.appName, 'Build App')
    t.is(result.identity, 'custom')
    t.is(result.label, 'hypernotification-helper-app-a')
    t.is(result.startupPath, paths.plistPath)
    t.is(result.keySummary.includes(KEY), false)

    const plist = await fs.readFile(paths.plistPath, 'utf8')
    t.ok(plist.includes('<string>/usr/local/bin/node</string>'))
    t.ok(plist.includes('<string>/opt/hn/daemon.js</string>'))
    t.ok(plist.includes('<string>' + paths.configPath + '</string>'))
    t.ok(plist.includes('<key>RunAtLoad</key>'))

    t.alike(fake.calls, [
      { command: '/bin/launchctl', args: ['bootstrap', 'gui/' + UID, paths.plistPath] }
    ])
  } finally {
    await removeDir(dir)
  }
})

test('helper-macos: installs two apps with isolated files and LaunchAgent labels, and reinstall cleans obsolete icon', async function (t) {
  const dir = await makeTempDir('hypernotification-macos-two-apps-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const pathsA = darwin.resolveHelperPaths({ env, appId: 'app-a' })
  const pathsB = darwin.resolveHelperPaths({ env, appId: 'app-b' })
  const iconA = path.join(dir, 'icon-a.png')
  const iconB = path.join(dir, 'icon-b.png')
  await fs.writeFile(iconA, PNG)
  await fs.writeFile(iconB, PNG2)
  const fake = fakeLaunchctl()

  try {
    await darwin.installHelper({ key: KEY, appId: 'app-a', appName: 'App A', icon: iconA }, { env, uid: UID, runCommand: fake.runCommand })
    await darwin.installHelper({ key: KEY2, appId: 'app-b', appName: 'App B', icon: iconB }, { env, uid: UID, runCommand: fake.runCommand })
    t.not(pathsA.configPath, pathsB.configPath)
    t.not(pathsA.plistPath, pathsB.plistPath)
    t.ok(await exists(pathsA.iconPath))
    t.ok(await exists(pathsB.iconPath))
    t.alike(await fs.readFile(pathsA.iconPath), PNG)
    t.alike(await fs.readFile(pathsB.iconPath), PNG2)
    t.ok(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-a'))
    t.ok(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-b'))

    await darwin.installHelper({ key: KEY2, appId: 'app-a', appName: 'App A Updated' }, { env, uid: UID, runCommand: fake.runCommand })
    t.is(await exists(pathsA.iconPath), false, 'obsolete icon removed on reinstall without --icon')
    t.ok(await exists(pathsB.iconPath), 'other app icon preserved')
    const updated = JSON.parse(await fs.readFile(pathsA.configPath, 'utf8'))
    t.is(updated.appName, 'App A Updated')
    t.is(updated.icon, undefined)
    t.ok(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-b'))
  } finally {
    await removeDir(dir)
  }
})

test('helper-macos: invalid input and storage conflicts fail before writing files or running launchctl', async function (t) {
  const dir = await makeTempDir('hypernotification-macos-invalid-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = darwin.resolveHelperPaths({ env, appId: 'app-a' })
  const fake = fakeLaunchctl()

  try {
    const bad = [
      [{ key: KEY, appId: '../bad' }, 'INVALID_APP_ID'],
      [{ key: KEY, appId: 'app-a', appName: 'bad/name' }, 'INVALID_APP_NAME'],
      [{ key: 'short', appId: 'app-a' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, appId: 'app-a', appStorage: paths.storage }, 'HELPER_STORAGE_CONFLICT'],
      [{ key: KEY, appId: 'app-a', icon: 'relative.png' }, 'INVALID_ICON'],
      [{ key: KEY, unknown: true }, 'INVALID_HELPER_CONFIG']
    ]
    for (const [input, code] of bad) {
      t.is(await expectCode(darwin.installHelper(input, { env, uid: UID, runCommand: fake.runCommand }), code), null, code)
    }
    t.is(fake.calls.length, 0, 'no launchctl command for invalid input')
    t.is(await exists(paths.configPath), false, 'no config written')
    t.is(await exists(paths.plistPath), false, 'no plist written')
  } finally {
    await removeDir(dir)
  }
})

test('helper-macos: failed LaunchAgent bootstrap rolls back config, plist and icon, preserving previous install', async function (t) {
  const dir = await makeTempDir('hypernotification-macos-rollback-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = darwin.resolveHelperPaths({ env, appId: 'rollback-app' })
  const iconA = path.join(dir, 'a.png')
  const iconB = path.join(dir, 'b.png')
  await fs.writeFile(iconA, PNG)
  await fs.writeFile(iconB, PNG2)
  let bootstrapFailures = 0
  const fake = fakeLaunchctl(({ args }) => {
    if (bootstrapFailures > 0 && args[0] === 'bootstrap') {
      bootstrapFailures--
      return { code: 5, stdout: '', stderr: 'bootstrap denied' }
    }
    return null
  }, ['gui/' + UID + '/hypernotification-helper-rollback-app'])

  try {
    bootstrapFailures = 1
    t.is(
      await expectCode(darwin.installHelper({
        key: KEY, appId: 'rollback-app', appName: 'Rollback App', icon: iconA
      }, { env, uid: UID, runCommand: fake.runCommand }), 'SERVICE_COMMAND_FAILED'),
      null
    )
    t.is(await exists(paths.configPath), false, 'no config left after failed bootstrap')
    t.is(await exists(paths.plistPath), false, 'no plist left after failed bootstrap')
    t.is(await exists(paths.iconPath), false, 'no icon left after failed bootstrap')

    bootstrapFailures = 0
    await darwin.installHelper({
      key: KEY, appId: 'rollback-app', appName: 'Rollback App', icon: iconA
    }, { env, uid: UID, runCommand: fake.runCommand })
    const originalConfig = await fs.readFile(paths.configPath, 'utf8')
    const originalPlist = await fs.readFile(paths.plistPath, 'utf8')

    bootstrapFailures = 1
    t.is(
      await expectCode(darwin.installHelper({
        key: KEY2, appId: 'rollback-app', appName: 'Rollback App 2', icon: iconB
      }, { env, uid: UID, runCommand: fake.runCommand }), 'SERVICE_COMMAND_FAILED'),
      null
    )
    t.is(await fs.readFile(paths.configPath, 'utf8'), originalConfig, 'previous config restored')
    t.is(await fs.readFile(paths.plistPath, 'utf8'), originalPlist, 'previous plist restored')
    t.alike(await fs.readFile(paths.iconPath), PNG, 'previous icon restored')
    t.ok(fake.loaded.has('gui/' + UID + '/hypernotification-helper-rollback-app'))
  } finally {
    await removeDir(dir)
  }
})

test('helper-macos: status, stop and uninstall(+purge) affect only the selected app', async function (t) {
  const dir = await makeTempDir('hypernotification-macos-lifecycle-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const pathsA = darwin.resolveHelperPaths({ env, appId: 'app-a' })
  const pathsB = darwin.resolveHelperPaths({ env, appId: 'app-b' })
  const iconA = path.join(dir, 'a.png')
  await fs.writeFile(iconA, PNG)
  const fake = fakeLaunchctl()

  try {
    const missing = await darwin.getHelperStatus({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(missing.state, 'not-installed')
    t.is(missing.installed, false)
    t.is(missing.configStatus, 'missing')

    await darwin.installHelper({ key: KEY, appId: 'app-a', appName: 'App A', icon: iconA }, { env, uid: UID, runCommand: fake.runCommand })
    await darwin.installHelper({ key: KEY2, appId: 'app-b' }, { env, uid: UID, runCommand: fake.runCommand })

    const active = await darwin.getHelperStatus({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(active.state, 'active')
    t.is(active.installed, true)
    t.is(active.appId, 'app-a')
    t.is(active.appName, 'App A')
    t.is(active.identity, 'custom')
    t.is(active.label, 'hypernotification-helper-app-a')
    t.is(active.startupPath, pathsA.plistPath)
    t.is(active.keySummary.includes(KEY), false)

    const stopped = await darwin.stopHelper({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(stopped.stopped, true)
    t.is(stopped.state, 'inactive')
    const inactive = await darwin.getHelperStatus({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(inactive.state, 'inactive')
    t.is(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-a'), false)
    t.is(await exists(pathsA.plistPath), true, 'stop keeps plist')
    t.is(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-b'), true, 'other app still active')

    const again = await darwin.stopHelper({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(again.stopped, true, 'stop is idempotent when plist is present')

    const uninstalled = await darwin.uninstallHelper({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(uninstalled.removedUnit, true)
    t.is(uninstalled.removedConfig, true)
    t.is(uninstalled.removedIcon, true)
    t.is(uninstalled.purgedStorage, false)
    t.is(await exists(pathsA.configPath), false)
    t.is(await exists(pathsA.plistPath), false)
    t.is(await exists(pathsA.iconPath), false)
    t.ok(await exists(pathsA.storage), 'storage preserved without purge')
    t.ok(await exists(pathsB.configPath), 'other app untouched')
    t.ok(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-b'))

    const idempotent = await darwin.uninstallHelper({ env, uid: UID, appId: 'app-a', runCommand: fake.runCommand })
    t.is(idempotent.removedUnit, false)

    const purged = await darwin.uninstallHelper({ env, uid: UID, appId: 'app-b', purge: true, runCommand: fake.runCommand })
    t.is(purged.purgedStorage, true)
    t.is(await exists(pathsB.storage), false)
    t.is(await exists(pathsB.plistPath), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-macos: CLI and Node helper API forward app identity and hide the full key', async function (t) {
  const dir = await makeTempDir('hypernotification-macos-cli-')
  const env = { HYPERNOTIFICATION_HELPER_HOME: dir }
  const paths = darwin.resolveHelperPaths({ env, appId: 'app-a' })
  const icon = path.join(dir, 'icon.png')
  await fs.writeFile(icon, PNG)
  const fake = fakeLaunchctl()
  const options = { env, uid: UID, platform: 'darwin', runCommand: fake.runCommand }
  const lines = []

  try {
    const parsed = parseCliArgs([
      'install', '--key', KEY, '--app-id', 'app-a', '--app-name', 'App A', '--icon', icon
    ])
    t.is(parsed.appId, 'app-a')
    t.is(parsed.appName, 'App A')
    t.is(parsed.icon, icon)

    const installed = await runCli([
      'install', '--key', KEY, '--app-id', 'app-a', '--app-name', 'App A', '--icon', icon
    ], { ...options, stdout: (line) => lines.push(line) })
    t.is(installed.appId, 'app-a')
    t.ok(fake.calls.some((call) => call.args[0] === 'bootstrap' && call.args[1] === 'gui/' + UID))
    t.is(lines.some((line) => line.includes('app: app-a')), true)
    t.is(lines.some((line) => line.includes('app name: App A')), true)
    t.is(lines.some((line) => line.includes('identity: custom')), true)
    t.is(lines.some((line) => line.includes(KEY)), false)
    t.is(lines.some((line) => line.includes('startup: ' + paths.plistPath)), true)

    const apiStatus = await helperApi.status({ appId: 'app-a' }, options)
    t.is(apiStatus.state, 'active')
    t.is(apiStatus.appName, 'App A')

    const statusLines = []
    await runCli(['status', '--app-id', 'app-a'], { ...options, stdout: (line) => statusLines.push(line) })
    t.is(statusLines.some((line) => line.includes(KEY)), false)

    const stopped = await helperApi.stop({ appId: 'app-a' }, options)
    t.is(stopped.stopped, true)

    const uninstalled = await helperApi.uninstall({ appId: 'app-a' }, options)
    t.is(uninstalled.removedConfig, true)
    t.is(fake.loaded.has('gui/' + UID + '/hypernotification-helper-app-a'), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-macos: adapter is registered for darwin without affecting other platforms', function (t) {
  const adapter = getPlatformAdapter('darwin')
  t.is(adapter.platform, 'darwin')
  t.is(adapter.serviceName, 'hypernotification-helper')
  t.is(getPlatformAdapter('linux').platform, 'linux')
  t.is(getPlatformAdapter('win32').platform, 'win32')
})
