const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const {
  SERVICE_NAME,
  STARTUP_VALUE_NAME,
  RUN_KEY,
  STARTUP_PATH,
  POWERSHELL_APP_USER_MODEL_ID,
  resolveHelperPaths,
  buildPopupEnv,
  buildNotifyArgs,
  createNotifier,
  quoteWindowsCommandArg,
  buildStartupCommand,
  createWindowsCommandRunner,
  parseRegistryQuery,
  installHelper,
  stopHelper,
  getHelperStatus,
  uninstallHelper
} = require('../helper/platform/win32')
const { runCli } = require('../helper/cli')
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

async function exists (filePath) {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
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

function fakeRunner (handler) {
  const calls = []
  const run = async (command, args) => {
    calls.push({ command, args: [...args] })
    if (handler) return handler(command, args, calls)
    if (command === 'reg.exe' && args[0] === 'query') {
      return { code: 1, stdout: '', stderr: 'missing' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { calls, run }
}

function registryOutput (commandLine) {
  return [
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    '    ' + STARTUP_VALUE_NAME + '    REG_SZ    ' + commandLine,
    ''
  ].join('\r\n')
}

function makeTempPaths (dir) {
  return resolveHelperPaths({
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    pathApi: path
  })
}

test('helper-windows: resolves Windows user-profile paths, fallbacks and isolated helper home', function (t) {
  t.is(SERVICE_NAME, 'hypernotification-helper')
  t.is(STARTUP_VALUE_NAME, 'HypernotificationHelper')
  t.is(RUN_KEY, 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run')
  t.is(STARTUP_PATH, RUN_KEY + '\\' + STARTUP_VALUE_NAME)

  const defaults = resolveHelperPaths({
    env: {
      USERPROFILE: 'C:\\Users\\Alice',
      APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local'
    }
  })
  t.is(defaults.configPath, 'C:\\Users\\Alice\\AppData\\Roaming\\hypernotification-helper\\config.json')
  t.is(defaults.storage, 'C:\\Users\\Alice\\AppData\\Local\\hypernotification-helper\\receiver')
  t.is(defaults.pidPath, 'C:\\Users\\Alice\\AppData\\Local\\hypernotification-helper\\helper.pid')
  t.is(defaults.registryKey, RUN_KEY)
  t.is(defaults.startupValueName, STARTUP_VALUE_NAME)
  t.is(defaults.startupPath, STARTUP_PATH)

  const fallback = resolveHelperPaths({
    env: { USERPROFILE: 'C:\\Users\\Bob' }
  })
  t.is(fallback.configPath, 'C:\\Users\\Bob\\AppData\\Roaming\\hypernotification-helper\\config.json')
  t.is(fallback.storage, 'C:\\Users\\Bob\\AppData\\Local\\hypernotification-helper\\receiver')

  const isolated = resolveHelperPaths({
    env: {
      USERPROFILE: 'C:\\Users\\Alice',
      APPDATA: 'C:\\Should\\Not\\Use',
      LOCALAPPDATA: 'C:\\Should\\Not\\Use',
      HYPERNOTIFICATION_HELPER_HOME: 'D:\\isolated helper home'
    }
  })
  t.is(isolated.configPath, 'D:\\isolated helper home\\AppData\\Roaming\\hypernotification-helper\\config.json')
  t.is(isolated.storage, 'D:\\isolated helper home\\AppData\\Local\\hypernotification-helper\\receiver')
  t.is(isolated.pidPath, 'D:\\isolated helper home\\AppData\\Local\\hypernotification-helper\\helper.pid')
})

test('helper-windows: popup notifier uses native WinRT toast with PowerShell AppUserModelID via Windows PowerShell without a shell', async function (t) {
  t.is(
    POWERSHELL_APP_USER_MODEL_ID,
    '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  )

  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    process.nextTick(() => child.emit('close', 0))
    return child
  }
  const scriptPath = 'C:\\Program Files\\Hypernotification\\helper\\platform\\win32-notify.ps1'
  const logger = fakeLogger()
  const notifier = createNotifier({
    spawn,
    scriptPath,
    logger,
    env: { Path: 'C:\\Windows\\System32' }
  })

  t.is(logger.logs.info.length, 1, 'notifier setting is logged once')
  const settingLine = (logger.logs.info[0] || []).join(' ')
  t.ok(settingLine.includes(POWERSHELL_APP_USER_MODEL_ID), 'setting log includes AppUserModelID')
  t.ok(settingLine.includes('powershell.exe'), 'setting log includes PowerShell command')
  t.ok(settingLine.includes(scriptPath), 'setting log includes notify script')
  t.is(logger.logs.error.length, 0)

  await notifier.notify({
    type: 'build.finished',
    title: '-Build "finished" <tag> & "quoted"',
    body: 'Unicode ✅ and\nnewlines <xml> & "body"',
    priority: 'high'
  })

  t.is(logger.logs.info.length, 1, 'notifier setting is not logged repeatedly')
  t.is(calls.length, 1)
  const call = calls[0]
  t.is(call.command, 'powershell.exe')
  t.alike(call.args, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath
  ])
  t.is(call.options.shell, false)
  t.alike(call.options.stdio, ['ignore', 'pipe', 'pipe'])
  t.is(call.options.windowsHide, true)
  t.is(call.options.env.HYPERNOTIFICATION_POPUP_TITLE, '-Build "finished" <tag> & "quoted"')
  t.is(call.options.env.HYPERNOTIFICATION_POPUP_BODY, 'Unicode ✅ and\nnewlines <xml> & "body"')
  t.is(call.options.env.HYPERNOTIFICATION_POPUP_ICON, 'Warning')
  t.is(call.options.env.Path, 'C:\\Windows\\System32')
  t.is(call.args.join(' ').includes('-Build'), false, 'title is not interpolated into command arguments')

  const env = buildPopupEnv({ type: 'message', title: '', body: '', priority: 'low' })
  t.alike(env, {
    HYPERNOTIFICATION_POPUP_TITLE: 'Hypernotification',
    HYPERNOTIFICATION_POPUP_BODY: 'message',
    HYPERNOTIFICATION_POPUP_ICON: 'Info'
  })
  t.alike(buildPopupEnv({ type: '', title: '', body: '', priority: 'normal' }), {
    HYPERNOTIFICATION_POPUP_TITLE: 'Hypernotification',
    HYPERNOTIFICATION_POPUP_BODY: 'Hypernotification',
    HYPERNOTIFICATION_POPUP_ICON: 'Info'
  })
  t.alike(buildPopupEnv({ type: 'note', title: 'Title', body: 'Body', priority: 'unknown' }).HYPERNOTIFICATION_POPUP_ICON, 'Info')

  const args = buildNotifyArgs({ scriptPath })
  t.is(args[args.length - 1], scriptPath)

  const script = await fs.readFile(path.resolve(__dirname, '../helper/platform/win32-notify.ps1'), 'utf8')
  t.ok(script.includes(POWERSHELL_APP_USER_MODEL_ID), 'script uses the working PowerShell AppUserModelID')
  t.ok(script.includes('Windows.UI.Notifications.ToastNotificationManager'))
  t.ok(script.includes('Windows.UI.Notifications.ToastNotification'))
  t.ok(script.includes('Windows.Data.Xml.Dom.XmlDocument'))
  t.ok(script.includes('ToastGeneric'))
  t.ok(script.includes('CreateTextNode($title)'), 'title is added as a text node')
  t.ok(script.includes('CreateTextNode($body)'), 'body is added as a text node')
  t.ok(script.includes('HYPERNOTIFICATION_POPUP_TITLE'))
  t.ok(script.includes('HYPERNOTIFICATION_POPUP_BODY'))
  t.ok(script.includes('[Console]::Error.WriteLine'), 'PowerShell script writes errors to stderr')
  t.ok(script.includes('exit 1'), 'PowerShell script exits non-zero on error')
  t.is(script.includes('System.Windows.Forms'), false, 'legacy WinForms balloon API was removed')
  t.is(script.includes('System.Drawing'), false, 'legacy WinForms drawing API was removed')
  t.is(script.includes('NotifyIcon'), false, 'legacy NotifyIcon balloon API was removed')
  t.is(script.includes('ShowBalloonTip'), false, 'legacy ShowBalloonTip API was removed')
  t.is(script.includes('CreateShortcut'), false, 'toast script does not create shortcuts')
  t.is(script.includes('WScript.Shell'), false, 'toast script does not use WScript.Shell shortcuts')
  t.is(script.includes('.lnk'), false, 'toast script does not reference shortcut files')

  const win32Source = await fs.readFile(path.resolve(__dirname, '../helper/platform/win32.js'), 'utf8')
  t.is(win32Source.includes('CreateShortcut'), false, 'Windows adapter does not create shortcuts')
  t.is(win32Source.includes('WScript.Shell'), false, 'Windows adapter does not use WScript.Shell shortcuts')
  t.is(win32Source.includes('.lnk'), false, 'Windows adapter does not reference shortcut files')
})

test('helper-windows: notifier reports spawn and non-zero exit failures as NOTIFY_FAILED', async function (t) {
  for (const mode of ['error', 'exit']) {
    const logger = fakeLogger()
    const spawn = () => {
      const child = new EventEmitter()
      process.nextTick(() => {
        if (mode === 'error') child.emit('error', new Error('powershell missing'))
        else child.emit('close', 1)
      })
      return child
    }
    const notifier = createNotifier({
      spawn,
      scriptPath: 'C:\\helper\\win32-notify.ps1',
      logger
    })
    const err = await notifier.notify({ type: 'note', title: 'T', body: 'B', priority: 'normal' }).then(
      () => null,
      (error) => error
    )
    t.is(err && err.code, 'NOTIFY_FAILED', mode)
    t.ok(logger.logs.error.length >= 1, mode + ' error is logged')
  }
})

test('helper-windows: notifier captures and logs PowerShell stderr and includes it in failures', async function (t) {
  const stderrText = 'Hypernotification toast error: access denied\n'
  const logger = fakeLogger()
  const spawn = (command, args, options) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    process.nextTick(() => {
      child.stderr.emit('data', stderrText)
      child.emit('close', 1, null)
    })
    return child
  }
  const notifier = createNotifier({
    spawn,
    scriptPath: 'C:\\helper\\win32-notify.ps1',
    logger
  })

  const err = await notifier.notify({ type: 'note', title: 'T', body: 'B', priority: 'normal' }).then(
    () => null,
    (error) => error
  )
  t.is(err && err.code, 'NOTIFY_FAILED')
  t.ok(err && err.message.includes('access denied'), 'error message includes PowerShell stderr')
  t.ok(
    logger.logs.error.some((entry) => entry.join(' ').includes('access denied')),
    'PowerShell stderr is logged by the helper'
  )

  const warningLogger = fakeLogger()
  const warningNotifier = createNotifier({
    spawn: () => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      process.nextTick(() => {
        child.stderr.emit('data', 'PowerShell warning text\n')
        child.emit('close', 0)
      })
      return child
    },
    scriptPath: 'C:\\helper\\win32-notify.ps1',
    logger: warningLogger
  })
  await warningNotifier.notify({ type: 'note', title: 'T', body: 'B', priority: 'normal' })
  t.ok(
    warningLogger.logs.error.some((entry) => entry.join(' ').includes('PowerShell warning text')),
    'PowerShell stderr is logged even on zero exit'
  )
})

test('helper-windows: builds quoted per-user Run startup command and enforces the 260-character limit', function (t) {
  t.is(quoteWindowsCommandArg('C:\\simple\\path.exe'), 'C:\\simple\\path.exe')
  t.is(quoteWindowsCommandArg('C:\\Program Files\\node.exe'), '"C:\\Program Files\\node.exe"')
  t.is(quoteWindowsCommandArg('C:\\path with "quote"\\x.exe'), '"C:\\path with \\"quote\\"\\x.exe"')

  const commandLine = buildStartupCommand({
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    daemonPath: 'C:\\Users\\Alice\\My App\\hypernotification\\helper\\daemon.js',
    configPath: 'C:\\Users\\Alice\\AppData\\Roaming\\hypernotification-helper\\config.json'
  })
  t.is(
    commandLine,
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Alice\\My App\\hypernotification\\helper\\daemon.js" --config "C:\\Users\\Alice\\AppData\\Roaming\\hypernotification-helper\\config.json"'
  )

  for (const options of [
    { nodePath: 'node.exe', daemonPath: 'C:\\daemon.js', configPath: 'C:\\config.json' },
    { nodePath: 'C:\\node.exe', daemonPath: 'C:\\daemon.js', configPath: 'C:\\bad\nconfig.json' }
  ]) {
    t.is(expectThrowCode(() => buildStartupCommand(options), 'INVALID_SERVICE_OPTIONS'), null)
  }

  const longRoot = 'C:\\' + 'a'.repeat(90) + '\\' + 'b'.repeat(90)
  t.is(expectThrowCode(() => buildStartupCommand({
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    daemonPath: longRoot + '\\daemon.js',
    configPath: longRoot + '\\config.json'
  }), 'STARTUP_COMMAND_TOO_LONG'), null)
})

test('helper-windows: registry runner normalizes exit codes and rejects spawn errors', async function (t) {
  const calls = []
  const runner = createWindowsCommandRunner({
    env: {},
    execFile: (command, args, options, callback) => {
      calls.push({ command, args, options })
      callback(Object.assign(new Error('exit 1'), { code: 1 }), 'out\r\n', 'missing')
    }
  })
  const result = await runner('reg.exe', ['query', RUN_KEY, '/v', STARTUP_VALUE_NAME])
  t.is(result.code, 1)
  t.is(result.stdout, 'out\r\n')
  t.is(result.stderr, 'missing')
  t.is(calls[0].command, 'reg.exe')
  t.alike(calls[0].args, ['query', RUN_KEY, '/v', STARTUP_VALUE_NAME])
  t.is(calls[0].options.shell, undefined)
  t.is(calls[0].options.windowsHide, true)

  const missing = createWindowsCommandRunner({
    env: {},
    execFile: (command, args, options, callback) => {
      callback(Object.assign(new Error('not found'), { code: 'ENOENT' }), '', '')
    }
  })
  let error = null
  try {
    await missing('reg.exe', ['query', RUN_KEY])
  } catch (err) {
    error = err
  }
  t.is(error && error.code, 'ENOENT')

  const cmd = '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Alice\\daemon.js" --config "C:\\config.json"'
  t.is(parseRegistryQuery(registryOutput(cmd), STARTUP_VALUE_NAME), cmd)
  t.is(parseRegistryQuery(registryOutput(cmd), 'OtherValue'), null)
  t.is(parseRegistryQuery('', STARTUP_VALUE_NAME), null)
})

test('helper-windows: install writes 0600 config, creates storage, registers Run startup, starts daemon and records PID', async function (t) {
  const dir = await makeTempDir('hypernotification-win-install-')
  const paths = makeTempPaths(dir)
  const runner = fakeRunner()
  const spawner = fakeSpawn(4242)

  try {
    const result = await installHelper({
      key: KEY.toUpperCase(),
      types: ['message', 'build.finished', 'message'],
      appStorage: path.join(dir, 'app-receiver')
    }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      spawn: spawner.spawn
    })

    const config = JSON.parse(await fs.readFile(paths.configPath, 'utf8'))
    t.alike(config, {
      v: 1,
      key: KEY,
      types: ['message', 'build.finished'],
      storage: paths.storage,
      appStorage: path.join(dir, 'app-receiver')
    })
    await assertConfigMode(t, paths.configPath)
    t.ok((await fs.stat(paths.storage)).isDirectory(), 'helper storage directory was created')
    t.is(await fs.readFile(paths.pidPath, 'utf8'), '4242')

    t.is(runner.calls.length, 2)
    t.alike(runner.calls[0], {
      command: 'reg.exe',
      args: ['query', RUN_KEY, '/v', STARTUP_VALUE_NAME]
    })
    const installCommand = runner.calls[1]
    t.is(installCommand.command, 'reg.exe')
    t.is(installCommand.args.length, 9)
    t.alike(installCommand.args.slice(0, 7), [
      'add',
      RUN_KEY,
      '/v',
      STARTUP_VALUE_NAME,
      '/t',
      'REG_SZ',
      '/d'
    ])
    const expectedCommand = buildStartupCommand({
      nodePath: process.execPath,
      daemonPath: path.resolve(__dirname, '../helper/daemon.js'),
      configPath: paths.configPath
    })
    t.is(installCommand.args[7], expectedCommand)
    t.is(installCommand.args[8], '/f')

    t.is(spawner.calls.length, 1)
    const started = spawner.calls[0]
    t.is(started.command, process.execPath)
    t.alike(started.args, [
      path.resolve(__dirname, '../helper/daemon.js'),
      '--config',
      paths.configPath
    ])
    t.is(started.options.detached, true)
    t.is(started.options.stdio, 'ignore')
    t.is(started.options.windowsHide, true)
    t.is(started.options.shell, false)
    t.is(spawner.children[0].unrefCalled, true)

    t.is(result.service, SERVICE_NAME)
    t.is(result.keySummary, KEY.slice(0, 12) + '...' + KEY.slice(-4))
    t.is(result.storage, paths.storage)
    t.is(result.configPath, paths.configPath)
    t.is(result.startupPath, STARTUP_PATH)
    t.is(result.startupCommand, expectedCommand)
    t.is(JSON.stringify(result).includes(KEY), false, 'install result does not expose the full key')
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: install validates input and Windows storage conflicts before touching files or commands', async function (t) {
  const dir = await makeTempDir('hypernotification-win-invalid-')
  const paths = makeTempPaths(dir)

  try {
    const badInputs = [
      [{}, 'INVALID_HELPER_CONFIG'],
      [{ key: 'short' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, types: 'message' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, appStorage: 'relative\\app' }, 'INVALID_HELPER_CONFIG'],
      [{ key: KEY, appStorage: paths.storage }, 'HELPER_STORAGE_CONFLICT'],
      [{ key: KEY, appStorage: path.join(paths.storage, 'nested') }, 'HELPER_STORAGE_CONFLICT'],
      [{ key: KEY, appStorage: path.dirname(paths.storage) }, 'HELPER_STORAGE_CONFLICT']
    ]

    for (const [input, code] of badInputs) {
      const runner = fakeRunner()
      const spawner = fakeSpawn()
      t.is(await expectCode(installHelper(input, {
        env: { HYPERNOTIFICATION_HELPER_HOME: dir },
        paths,
        pathApi: path,
        runCommand: runner.run,
        spawn: spawner.spawn
      }), code), null)
      t.is(runner.calls.length, 0, 'no registry command for invalid config')
      t.is(spawner.calls.length, 0, 'no daemon spawn for invalid config')
    }

    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.storage), false)
    t.is(await exists(paths.pidPath), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: reinstall stops the old daemon, updates config and startup entry, and starts a new daemon', async function (t) {
  const dir = await makeTempDir('hypernotification-win-reinstall-')
  const paths = makeTempPaths(dir)
  let installed = false
  const runner = fakeRunner((command, args) => {
    if (command === 'reg.exe' && args[0] === 'query') {
      return installed
        ? { code: 0, stdout: registryOutput('"old command"'), stderr: '' }
        : { code: 1, stdout: '', stderr: 'missing' }
    }
    if (command === 'reg.exe' && args[0] === 'add') {
      installed = true
      return { code: 0, stdout: 'ok', stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  })
  const spawner = fakeSpawn(4242)
  let running = { 4242: true }

  const options = {
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    paths,
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn,
    isProcessRunning: (pid) => running[pid] === true
  }

  try {
    await installHelper({ key: KEY, types: ['message'] }, options)
    t.is(await fs.readFile(paths.pidPath, 'utf8'), '4242')
    runner.calls.length = 0
    spawner.calls.length = 0

    const result = await installHelper({ key: KEY2, types: [] }, options)
    t.is(result.keySummary, KEY2.slice(0, 12) + '...' + KEY2.slice(-4))
    t.is(result.restarted, true)

    const config = JSON.parse(await fs.readFile(paths.configPath, 'utf8'))
    t.is(config.key, KEY2)
    t.alike(config.types, [])
    await assertConfigMode(t, paths.configPath)

    const killCall = runner.calls.find((call) => call.command === 'taskkill.exe')
    t.ok(killCall, 'old running daemon was stopped')
    t.alike(killCall.args, ['/PID', '4242', '/T', '/F'])

    const addCall = runner.calls.find((call) => call.command === 'reg.exe' && call.args[0] === 'add')
    t.ok(addCall, 'startup entry was updated')
    t.is(addCall.args[7], buildStartupCommand({
      nodePath: process.execPath,
      daemonPath: path.resolve(__dirname, '../helper/daemon.js'),
      configPath: paths.configPath
    }))

    t.is(spawner.calls.length, 1)
    t.is(spawner.calls[0].options.detached, true)
    t.is(await fs.readFile(paths.pidPath, 'utf8'), '4242')
    running = { 4242: true }
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: registry and daemon start failures report SERVICE_COMMAND_FAILED', async function (t) {
  const dir = await makeTempDir('hypernotification-win-fail-')
  const paths = makeTempPaths(dir)

  try {
    const addFail = fakeRunner((command, args) => {
      if (command === 'reg.exe' && args[0] === 'query') return { code: 1, stdout: '', stderr: 'missing' }
      if (command === 'reg.exe' && args[0] === 'add') return { code: 1, stdout: '', stderr: 'denied' }
      return { code: 0, stdout: '', stderr: '' }
    })
    const spawner = fakeSpawn()
    t.is(await expectCode(installHelper({ key: KEY }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: addFail.run,
      spawn: spawner.spawn
    }), 'SERVICE_COMMAND_FAILED'), null)
    t.is(spawner.calls.length, 0, 'daemon is not started when registry write fails')

    const runner = fakeRunner()
    const badSpawn = () => {
      const child = new EventEmitter()
      child.pid = undefined
      child.unref = () => {}
      return child
    }
    t.is(await expectCode(installHelper({ key: KEY }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      spawn: badSpawn
    }), 'SERVICE_COMMAND_FAILED'), null)
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: status reports not-installed, active and inactive without printing the full key', async function (t) {
  const dir = await makeTempDir('hypernotification-win-status-')
  const paths = makeTempPaths(dir)

  try {
    const missing = fakeRunner()
    const before = await getHelperStatus({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: missing.run,
      isProcessRunning: () => false
    })
    t.is(before.state, 'not-installed')
    t.is(before.installed, false)
    t.is(before.keySummary, null)
    t.alike(missing.calls, [{
      command: 'reg.exe',
      args: ['query', RUN_KEY, '/v', STARTUP_VALUE_NAME]
    }])

    await installHelper({ key: KEY, types: ['message'] }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: fakeRunner().run,
      spawn: fakeSpawn(4242).spawn
    })

    const commandLine = buildStartupCommand({
      nodePath: process.execPath,
      daemonPath: path.resolve(__dirname, '../helper/daemon.js'),
      configPath: paths.configPath
    })
    const installedRunner = fakeRunner((command, args) => {
      if (command === 'reg.exe' && args[0] === 'query') {
        return { code: 0, stdout: registryOutput(commandLine), stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    })

    const active = await getHelperStatus({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: installedRunner.run,
      isProcessRunning: (pid) => pid === 4242
    })
    t.is(active.state, 'active')
    t.is(active.installed, true)
    t.is(active.keySummary, KEY.slice(0, 12) + '...' + KEY.slice(-4))
    t.is(active.storage, paths.storage)
    t.alike(active.types, ['message'])
    t.is(active.startupPath, STARTUP_PATH)
    t.is(active.startupCommand, commandLine)
    t.is(JSON.stringify(active).includes(KEY), false, 'status object does not expose the full key')

    const inactive = await getHelperStatus({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: installedRunner.run,
      isProcessRunning: () => false
    })
    t.is(inactive.state, 'inactive')
    t.is(inactive.installed, true)

    await fs.writeFile(paths.pidPath, 'not-a-pid')
    const stale = await getHelperStatus({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: installedRunner.run,
      isProcessRunning: () => true
    })
    t.is(stale.state, 'inactive')

    const broken = fakeRunner(() => { throw new Error('reg unavailable') })
    const brokenStatus = await getHelperStatus({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: broken.run,
      isProcessRunning: () => true
    })
    t.is(brokenStatus.state, 'not-installed')
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: stop is idempotent, terminates a running daemon, and preserves startup, config and storage', async function (t) {
  const dir = await makeTempDir('hypernotification-win-stop-')
  const paths = makeTempPaths(dir)

  try {
    await installHelper({ key: KEY }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: fakeRunner().run,
      spawn: fakeSpawn(4242).spawn
    })
    const marker = path.join(paths.storage, 'keep-me')
    await fs.writeFile(marker, 'data')

    const notInstalledRunner = fakeRunner()
    const notInstalled = await stopHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: notInstalledRunner.run,
      isProcessRunning: () => true
    })
    t.is(notInstalled.stopped, false)
    t.is(notInstalled.state, 'not-installed')
    t.is(notInstalledRunner.calls.filter((c) => c.command === 'taskkill.exe').length, 0)

    const installedRunner = fakeRunner((command, args) => {
      if (command === 'reg.exe' && args[0] === 'query') {
        return { code: 0, stdout: registryOutput('cmd'), stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    })
    const first = await stopHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: installedRunner.run,
      isProcessRunning: (pid) => pid === 4242
    })
    t.is(first.stopped, true)
    t.is(first.state, 'inactive')
    t.is(installedRunner.calls.some((call) => call.command === 'taskkill.exe'), true)
    const killCall = installedRunner.calls.find((call) => call.command === 'taskkill.exe')
    t.alike(killCall.args, ['/PID', '4242', '/T', '/F'])
    t.is(installedRunner.calls.some((call) => call.command === 'reg.exe' && call.args[0] === 'delete'), false)
    t.is(await exists(paths.pidPath), false)
    t.ok(await exists(paths.configPath))
    t.ok(await exists(paths.storage))
    t.ok(await exists(marker))

    await fs.writeFile(paths.pidPath, '9999')
    installedRunner.calls.length = 0
    const second = await stopHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: installedRunner.run,
      isProcessRunning: () => false
    })
    t.is(second.stopped, true)
    t.is(installedRunner.calls.some((call) => call.command === 'taskkill.exe'), false)
    t.is(await exists(paths.pidPath), false)
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: uninstall removes startup and config, preserves storage, purges only on request and is idempotent', async function (t) {
  const dir = await makeTempDir('hypernotification-win-uninstall-')
  const paths = makeTempPaths(dir)
  let installed = false

  function makeRegistryRunner (options = {}) {
    return fakeRunner((command, args) => {
      if (command === 'reg.exe' && args[0] === 'query') {
        return installed
          ? { code: 0, stdout: registryOutput('"node" "daemon" --config "config"'), stderr: '' }
          : { code: 1, stdout: '', stderr: 'missing' }
      }
      if (command === 'reg.exe' && args[0] === 'add') {
        if (options.failAdd) return { code: 1, stdout: '', stderr: 'denied' }
        installed = true
        return { code: 0, stdout: '', stderr: '' }
      }
      if (command === 'reg.exe' && args[0] === 'delete') {
        if (options.failDelete) return { code: 1, stdout: '', stderr: 'denied' }
        installed = false
        return { code: 0, stdout: '', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    })
  }

  try {
    const runner = makeRegistryRunner()
    await installHelper({ key: KEY }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      spawn: fakeSpawn(4242).spawn
    })
    const marker = path.join(paths.storage, 'keep-me')
    await fs.writeFile(marker, 'data')
    runner.calls.length = 0

    const first = await uninstallHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      isProcessRunning: (pid) => pid === 4242
    })
    t.is(first.removedStartup, true)
    t.is(first.removedConfig, true)
    t.is(first.purgedStorage, false)
    t.is(first.storagePreserved, true)
    t.is(first.startupPath, STARTUP_PATH)

    const deleteCall = runner.calls.find((call) => call.command === 'reg.exe' && call.args[0] === 'delete')
    t.alike(deleteCall.args, ['delete', RUN_KEY, '/v', STARTUP_VALUE_NAME, '/f'])
    const killCall = runner.calls.find((call) => call.command === 'taskkill.exe')
    t.alike(killCall.args, ['/PID', '4242', '/T', '/F'])
    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.pidPath), false)
    t.is(await exists(paths.storage), true)
    t.ok(await exists(marker))

    runner.calls.length = 0
    const second = await uninstallHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      isProcessRunning: () => true
    })
    t.is(second.removedStartup, false)
    t.is(second.removedConfig, false)
    t.is(second.purgedStorage, false)
    t.is(runner.calls.some((call) => call.command === 'reg.exe' && call.args[0] === 'delete'), false)
    t.ok(await exists(marker))

    installed = false
    await installHelper({ key: KEY }, {
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      spawn: fakeSpawn(4242).spawn
    })
    const marker2 = path.join(paths.storage, 'purge-me')
    await fs.writeFile(marker2, 'data')
    runner.calls.length = 0

    const purged = await uninstallHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: runner.run,
      isProcessRunning: () => false,
      purge: true
    })
    t.is(purged.removedStartup, true)
    t.is(purged.removedConfig, true)
    t.is(purged.purgedStorage, true)
    t.is(purged.storagePreserved, false)
    t.is(await exists(paths.storage), false)

    const deleteFailRunner = makeRegistryRunner({ failDelete: true })
    installed = true
    t.is(await expectCode(uninstallHelper({
      env: { HYPERNOTIFICATION_HELPER_HOME: dir },
      paths,
      pathApi: path,
      runCommand: deleteFailRunner.run,
      isProcessRunning: () => false
    }), 'SERVICE_COMMAND_FAILED'), null)
  } finally {
    await removeDir(dir)
  }
})

test('helper-windows: CLI install/status/uninstall output avoids the full key and shows native startup entry', async function (t) {
  const dir = await makeTempDir('hypernotification-win-cli-')
  const paths = makeTempPaths(dir)
  let installed = false
  let spawned = 0
  const runner = fakeRunner((command, args) => {
    if (command === 'reg.exe' && args[0] === 'query') {
      return installed
        ? { code: 0, stdout: registryOutput(buildStartupCommand({
            nodePath: process.execPath,
            daemonPath: path.resolve(__dirname, '../helper/daemon.js'),
            configPath: paths.configPath
          })), stderr: '' }
        : { code: 1, stdout: '', stderr: 'missing' }
    }
    if (command === 'reg.exe' && args[0] === 'add') {
      installed = true
      return { code: 0, stdout: '', stderr: '' }
    }
    if (command === 'reg.exe' && args[0] === 'delete') {
      installed = false
      return { code: 0, stdout: '', stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  })
  const spawner = {
    spawn: () => {
      spawned++
      const child = new EventEmitter()
      child.pid = 4242
      child.unref = () => {}
      return child
    }
  }
  const out = []
  const err = []
  const options = {
    platform: 'win32',
    env: { HYPERNOTIFICATION_HELPER_HOME: dir },
    paths,
    pathApi: path,
    runCommand: runner.run,
    spawn: spawner.spawn,
    isProcessRunning: (pid) => pid === 4242,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line)
  }

  try {
    const install = await runCli(['install', '--key', KEY, '--types', 'message,build.finished'], options)
    t.is(install.storage, paths.storage)
    t.is(install.startupPath, STARTUP_PATH)
    t.is(spawned, 1)
    let text = out.join('\n')
    t.ok(text.includes('Installed hypernotification helper.'))
    t.ok(text.includes(paths.configPath))
    t.ok(text.includes('startup: ' + STARTUP_PATH))
    t.is(text.includes(KEY), false)
    t.is(err.length, 0)

    out.length = 0
    const status = await runCli(['status'], options)
    t.is(status.state, 'active')
    text = out.join('\n')
    t.ok(text.includes('state: active'))
    t.ok(text.includes('key: ' + KEY.slice(0, 12) + '...' + KEY.slice(-4)))
    t.ok(text.includes('storage: ' + paths.storage))
    t.ok(text.includes('types: message,build.finished'))
    t.ok(text.includes('startup: ' + STARTUP_PATH))
    t.is(text.includes(KEY), false)
    t.is(err.length, 0)

    out.length = 0
    const uninstall = await runCli(['uninstall'], options)
    t.is(uninstall.removedStartup, true)
    text = out.join('\n')
    t.ok(text.includes('Uninstalled hypernotification helper.'))
    t.ok(text.includes('(preserved)'))
    t.is(text.includes(KEY), false)
    t.is(await exists(paths.configPath), false)
    t.is(await exists(paths.storage), true)
  } finally {
    await removeDir(dir)
  }
})
