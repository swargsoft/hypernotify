'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { createError } = require('../../src/errors')
const { validateHelperConfig, loadHelperConfig } = require('../config')

const SERVICE_NAME = 'hypernotification-helper'
const STARTUP_VALUE_NAME = 'HypernotificationHelper'
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const STARTUP_PATH = RUN_KEY + '\\' + STARTUP_VALUE_NAME
const DEFAULT_DAEMON_PATH = path.resolve(__dirname, '..', 'daemon.js')
const DEFAULT_NOTIFY_SCRIPT = path.resolve(__dirname, 'win32-notify.ps1')
const DEFAULT_POWERSHELL = 'powershell.exe'
const POWERSHELL_APP_USER_MODEL_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
const MAX_STARTUP_COMMAND = 260
const INSTALL_FIELDS = new Set(['key', 'types', 'appStorage'])
const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const POPUP_ENV_KEYS = Object.freeze({
  title: 'HYPERNOTIFICATION_POPUP_TITLE',
  body: 'HYPERNOTIFICATION_POPUP_BODY',
  icon: 'HYPERNOTIFICATION_POPUP_ICON'
})

function resolveHelperPaths (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  let home
  let configHome
  let dataHome

  if (env.HYPERNOTIFICATION_HELPER_HOME) {
    home = pathApi.resolve(env.HYPERNOTIFICATION_HELPER_HOME)
    configHome = pathApi.join(home, 'AppData', 'Roaming')
    dataHome = pathApi.join(home, 'AppData', 'Local')
  } else {
    const userProfile = env.USERPROFILE || env.HOME || os.homedir()
    home = pathApi.resolve(userProfile)
    configHome = env.APPDATA
      ? pathApi.resolve(env.APPDATA)
      : pathApi.join(home, 'AppData', 'Roaming')
    dataHome = env.LOCALAPPDATA
      ? pathApi.resolve(env.LOCALAPPDATA)
      : pathApi.join(home, 'AppData', 'Local')
  }

  const configDir = pathApi.join(configHome, SERVICE_NAME)
  const dataDir = pathApi.join(dataHome, SERVICE_NAME)

  return {
    home,
    configHome,
    dataHome,
    configDir,
    configPath: pathApi.join(configDir, 'config.json'),
    dataDir,
    storage: pathApi.join(dataDir, 'receiver'),
    pidPath: pathApi.join(dataDir, 'helper.pid'),
    registryKey: RUN_KEY,
    startupValueName: STARTUP_VALUE_NAME,
    startupPath: STARTUP_PATH
  }
}

function summarizeKey (key) {
  if (typeof key !== 'string' || key.length < 16) return null
  return key.slice(0, 12) + '...' + key.slice(-4)
}

function popupTitle (notification) {
  const title = notification && typeof notification.title === 'string' && notification.title.length > 0
    ? notification.title
    : 'Hypernotification'
  return title
}

function popupBody (notification) {
  if (notification && typeof notification.body === 'string' && notification.body.length > 0) {
    return notification.body
  }
  if (notification && typeof notification.type === 'string' && notification.type.length > 0) {
    return notification.type
  }
  return 'Hypernotification'
}

function popupIcon (notification) {
  return notification && notification.priority === 'high' ? 'Warning' : 'Info'
}

function buildPopupEnv (notification) {
  return {
    [POPUP_ENV_KEYS.title]: popupTitle(notification),
    [POPUP_ENV_KEYS.body]: popupBody(notification),
    [POPUP_ENV_KEYS.icon]: popupIcon(notification)
  }
}

function buildNotifyArgs (options = {}) {
  const scriptPath = typeof options.scriptPath === 'string' && options.scriptPath.length > 0
    ? options.scriptPath
    : DEFAULT_NOTIFY_SCRIPT
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath
  ]
}

function createNotifier (options = {}) {
  const command = typeof options.command === 'string' && options.command.length > 0
    ? options.command
    : DEFAULT_POWERSHELL
  const spawnImpl = typeof options.spawn === 'function' ? options.spawn : spawn
  const baseEnv = options.env || process.env
  const scriptPath = options.scriptPath || DEFAULT_NOTIFY_SCRIPT
  const logger = options.logger || null

  if (logger && typeof logger.info === 'function') {
    logger.info(
      'hypernotification helper Windows notifier setting: powershell=' + command +
      ' appUserModelId=' + POWERSHELL_APP_USER_MODEL_ID +
      ' script=' + scriptPath
    )
  }

  function logError (message) {
    if (logger && typeof logger.error === 'function') {
      logger.error('hypernotification helper Windows notifier error: ' + message)
    }
  }

  async function notify (notification) {
    const args = buildNotifyArgs({ scriptPath })
    const env = { ...baseEnv, ...buildPopupEnv(notification) }
    await new Promise((resolve, reject) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      const finish = (err) => {
        if (settled) return
        settled = true
        if (err) reject(err)
        else resolve()
      }
      const append = (current, chunk) => {
        const text = typeof chunk === 'string'
          ? chunk
          : (chunk && typeof chunk.toString === 'function' ? chunk.toString('utf8') : String(chunk))
        const next = current + text
        return next.length > 16384 ? next.slice(0, 16384) : next
      }
      const combinedOutput = () => {
        const errText = stderr.trim()
        const outText = stdout.trim()
        if (errText && outText) return errText + '\n' + outText
        return errText || outText
      }

      let child
      try {
        child = spawnImpl(command, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
          env
        })
      } catch (err) {
        const message = 'could not start Windows popup notifier'
        logError(message + ': ' + ((err && err.message) || String(err)))
        finish(createError('NOTIFY_FAILED', message, err))
        return
      }

      if (!child || typeof child.once !== 'function') {
        const message = 'Windows popup notifier did not return a process'
        logError(message)
        finish(createError('NOTIFY_FAILED', message))
        return
      }

      if (child.stdout && typeof child.stdout.on === 'function') {
        child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk) })
      }
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk) })
      }

      child.once('error', (err) => {
        if (settled) return
        const output = combinedOutput()
        const reason = (err && err.message) || String(err)
        logError('Windows popup notifier failed to start: ' + reason + (output ? ': ' + output : ''))
        finish(createError('NOTIFY_FAILED', 'Windows popup notifier failed to start', err))
      })
      child.once('close', (code, signal) => {
        if (settled) return
        const output = combinedOutput()
        if (code === 0) {
          if (output) logError('PowerShell output: ' + output)
          finish(null)
          return
        }
        const status = signal ? 'signal ' + signal : 'code ' + code
        const message = 'Windows popup notifier exited with ' + status + (output ? ': ' + output : '')
        logError(message)
        finish(createError('NOTIFY_FAILED', message))
      })
    })
  }

  return { notify }
}

function quoteWindowsArg (value, forceQuotes) {
  const arg = String(value)
  if (arg.length === 0) return '""'
  if (!forceQuotes && !/[\s"]/.test(arg)) return arg

  let result = '"'
  let backslashes = 0
  for (const char of arg) {
    if (char === '\\') {
      backslashes++
    } else if (char === '"') {
      result += '\\'.repeat(backslashes * 2 + 1) + '"'
      backslashes = 0
    } else {
      result += '\\'.repeat(backslashes) + char
      backslashes = 0
    }
  }
  result += '\\'.repeat(backslashes * 2) + '"'
  return result
}

function quoteWindowsCommandArg (value) {
  return quoteWindowsArg(value, false)
}

function assertServicePath (name, value, pathApi) {
  if (typeof value !== 'string' || value.length === 0 || !pathApi.isAbsolute(value)) {
    throw createError('INVALID_SERVICE_OPTIONS', name + ' must be an absolute path')
  }
  if (CONTROL_CHARS.test(value) || value.includes('"')) {
    throw createError('INVALID_SERVICE_OPTIONS', name + ' contains invalid characters')
  }
}

function buildStartupCommand (options = {}) {
  const pathApi = options.pathApi || path.win32
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const configPath = options.configPath

  assertServicePath('nodePath', nodePath, pathApi)
  assertServicePath('daemonPath', daemonPath, pathApi)
  assertServicePath('configPath', configPath, pathApi)

  const commandLine = [
    quoteWindowsArg(nodePath, true),
    quoteWindowsArg(daemonPath, true),
    '--config',
    quoteWindowsArg(configPath, true)
  ].join(' ')

  if (commandLine.length > MAX_STARTUP_COMMAND) {
    throw createError(
      'STARTUP_COMMAND_TOO_LONG',
      'Windows Run startup command exceeds ' + MAX_STARTUP_COMMAND + ' characters'
    )
  }
  return commandLine
}

function createWindowsCommandRunner (options = {}) {
  const env = options.env || process.env
  const execFileImpl = options.execFile || execFile

  return function runCommand (command, args) {
    return new Promise((resolve, reject) => {
      execFileImpl(command, args, { env, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
        if (err && (typeof err.code === 'string' || err.signal)) {
          reject(err)
          return
        }
        resolve({
          code: err && typeof err.code === 'number' ? err.code : 0,
          stdout: stdout || '',
          stderr: stderr || ''
        })
      })
    })
  }
}

function parseRegistryQuery (stdout, valueName) {
  const lines = String(stdout || '').split(/\r?\n/)
  const wanted = String(valueName).toLowerCase()
  for (const line of lines) {
    const match = line.trim().match(/^(\S+)\s+(REG_\w+)\s+(.*)$/)
    if (!match) continue
    if (match[1].toLowerCase() !== wanted) continue
    if (match[2].toUpperCase() !== 'REG_SZ') continue
    return match[3].trim()
  }
  return null
}

async function queryStartupEntry (runCommand) {
  let result
  try {
    result = await runCommand('reg.exe', ['query', RUN_KEY, '/v', STARTUP_VALUE_NAME])
  } catch (err) {
    throw createError('SERVICE_COMMAND_FAILED', 'reg.exe query could not run', err)
  }

  if (result && result.code === 1) {
    return { exists: false, commandLine: null }
  }
  if (!result || result.code !== 0) {
    const detail = result && result.stderr ? ': ' + String(result.stderr).trim() : ''
    throw createError(
      'SERVICE_COMMAND_FAILED',
      'reg.exe query failed with code ' + (result ? result.code : 'unknown') + detail
    )
  }

  const commandLine = parseRegistryQuery(result.stdout, STARTUP_VALUE_NAME)
  return { exists: commandLine !== null, commandLine }
}

async function runCommandChecked (runCommand, command, args, description) {
  let result
  try {
    result = await runCommand(command, args)
  } catch (err) {
    throw createError(
      'SERVICE_COMMAND_FAILED',
      command + ' ' + description + ' could not run',
      err
    )
  }
  if (!result || result.code !== 0) {
    const detail = result && result.stderr ? ': ' + String(result.stderr).trim() : ''
    throw createError(
      'SERVICE_COMMAND_FAILED',
      command + ' ' + description + ' failed with code ' + (result ? result.code : 'unknown') + detail
    )
  }
  return result
}

async function pathExists (filePath) {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

async function writeFileMode (filePath, data, mode) {
  await fs.writeFile(filePath, data, { encoding: 'utf8', mode })
  await fs.chmod(filePath, mode)
}

async function readPidFile (paths) {
  if (!paths.pidPath) return null
  let text
  try {
    text = await fs.readFile(paths.pidPath, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const pid = Number(trimmed)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

function defaultIsProcessRunning (pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return Boolean(err && err.code === 'EPERM')
  }
}

async function stopRunningProcess (options, paths) {
  const pid = await readPidFile(paths)
  if (pid === null) return false
  const isProcessRunning = typeof options.isProcessRunning === 'function'
    ? options.isProcessRunning
    : defaultIsProcessRunning
  const running = Boolean(isProcessRunning(pid))
  if (running) {
    await runCommandChecked(
      options.runCommand,
      'taskkill.exe',
      ['/PID', String(pid), '/T', '/F'],
      'stop helper daemon'
    )
  }
  await fs.rm(paths.pidPath, { force: true })
  return running
}

async function startDaemon (options, paths) {
  const nodePath = options.nodePath
  const daemonPath = options.daemonPath
  const env = options.env
  let child
  try {
    child = options.spawn(nodePath, [daemonPath, '--config', paths.configPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
      env
    })
  } catch (err) {
    throw createError('SERVICE_COMMAND_FAILED', 'could not start helper daemon', err)
  }
  if (!child || typeof child.pid !== 'number' || !Number.isInteger(child.pid) || child.pid <= 0) {
    throw createError('SERVICE_COMMAND_FAILED', 'helper daemon did not provide a process id')
  }
  if (typeof child.once === 'function') {
    child.once('error', () => {})
  }
  if (typeof child.unref === 'function') child.unref()
  return child.pid
}

function readInstallInput (input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw createError('INVALID_HELPER_CONFIG', 'install input must be an object')
  }
  for (const name of Object.keys(input)) {
    if (!INSTALL_FIELDS.has(name)) {
      throw createError('INVALID_HELPER_CONFIG', 'unknown install option: ' + name)
    }
  }
  return input
}

async function installHelper (input, options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const paths = options.paths || resolveHelperPaths({ env, pathApi })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })
  const spawnImpl = options.spawn || spawn
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const installInput = readInstallInput(input)

  const rawConfig = {
    v: 1,
    key: installInput.key,
    storage: paths.storage
  }
  if (Object.prototype.hasOwnProperty.call(installInput, 'types') && installInput.types !== undefined) {
    rawConfig.types = installInput.types
  }
  if (Object.prototype.hasOwnProperty.call(installInput, 'appStorage') && installInput.appStorage !== undefined) {
    rawConfig.appStorage = installInput.appStorage
  }

  const config = validateHelperConfig(rawConfig, { platform: 'win32', pathApi })
  const commandLine = buildStartupCommand({
    nodePath,
    daemonPath,
    configPath: paths.configPath,
    pathApi
  })

  const existing = await queryStartupEntry(runCommand)
  const shared = {
    runCommand,
    isProcessRunning: options.isProcessRunning
  }
  if (existing.exists) {
    await stopRunningProcess(shared, paths)
  }

  await fs.mkdir(paths.configDir, { recursive: true, mode: 0o700 })
  await fs.mkdir(config.storage, { recursive: true, mode: 0o700 })
  await fs.mkdir(paths.dataDir, { recursive: true, mode: 0o700 })

  await writeFileMode(paths.configPath, JSON.stringify(config, null, 2) + '\n', 0o600)
  await runCommandChecked(
    runCommand,
    'reg.exe',
    ['add', RUN_KEY, '/v', STARTUP_VALUE_NAME, '/t', 'REG_SZ', '/d', commandLine, '/f'],
    'register login startup'
  )

  const pid = await startDaemon({
    nodePath,
    daemonPath,
    env,
    spawn: spawnImpl
  }, paths)
  await writeFileMode(paths.pidPath, String(pid), 0o600)

  return {
    ok: true,
    service: SERVICE_NAME,
    keySummary: summarizeKey(config.key),
    types: config.types !== undefined ? config.types : null,
    storage: config.storage,
    appStorage: config.appStorage !== undefined ? config.appStorage : null,
    configPath: paths.configPath,
    startupPath: paths.startupPath,
    startupCommand: commandLine,
    restarted: existing.exists
  }
}

async function stopHelper (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const paths = options.paths || resolveHelperPaths({ env, pathApi })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })

  const entry = await queryStartupEntry(runCommand)
  if (!entry.exists) {
    return {
      stopped: false,
      state: 'not-installed',
      configPath: paths.configPath,
      startupPath: paths.startupPath,
      storage: paths.storage
    }
  }

  await stopRunningProcess({
    runCommand,
    isProcessRunning: options.isProcessRunning
  }, paths)

  return {
    stopped: true,
    state: 'inactive',
    configPath: paths.configPath,
    startupPath: paths.startupPath,
    storage: paths.storage
  }
}

async function getHelperStatus (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const paths = options.paths || resolveHelperPaths({ env, pathApi })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })
  const isProcessRunning = typeof options.isProcessRunning === 'function'
    ? options.isProcessRunning
    : defaultIsProcessRunning

  let entry = { exists: false, commandLine: null }
  try {
    entry = await queryStartupEntry(runCommand)
  } catch {
    entry = { exists: false, commandLine: null }
  }

  let state = 'not-installed'
  if (entry.exists) {
    const pid = await readPidFile(paths)
    const active = pid !== null && Boolean(isProcessRunning(pid))
    state = active ? 'active' : 'inactive'
  }

  let config = null
  let configStatus = 'missing'
  try {
    config = await loadHelperConfig(paths.configPath, { platform: 'win32', pathApi })
    configStatus = 'ok'
  } catch (err) {
    if (err && err.code === 'HELPER_CONFIG_NOT_FOUND') {
      configStatus = 'missing'
    } else {
      configStatus = 'invalid'
    }
  }

  return {
    state,
    installed: entry.exists,
    keySummary: config ? summarizeKey(config.key) : null,
    storage: config ? config.storage : paths.storage,
    types: config && config.types !== undefined ? config.types : null,
    appStorage: config && config.appStorage !== undefined ? config.appStorage : null,
    configPath: paths.configPath,
    startupPath: paths.startupPath,
    startupCommand: entry.exists ? entry.commandLine : null,
    configStatus
  }
}

async function removeFileIfExists (filePath) {
  const existed = await pathExists(filePath)
  if (existed) await fs.rm(filePath, { force: true })
  return existed
}

async function uninstallHelper (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const paths = options.paths || resolveHelperPaths({ env, pathApi })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })
  const purge = options.purge === true

  let config = null
  try {
    config = await loadHelperConfig(paths.configPath, { platform: 'win32', pathApi })
  } catch (err) {
    if (err && err.code !== 'HELPER_CONFIG_NOT_FOUND' && purge) {
      throw err
    }
  }

  const storagePath = config ? config.storage : paths.storage
  const entry = await queryStartupEntry(runCommand)
  const entryExisted = entry.exists

  if (entryExisted) {
    await stopRunningProcess({
      runCommand,
      isProcessRunning: options.isProcessRunning
    }, paths)
    await runCommandChecked(
      runCommand,
      'reg.exe',
      ['delete', RUN_KEY, '/v', STARTUP_VALUE_NAME, '/f'],
      'remove login startup'
    )
  }

  const removedConfig = await removeFileIfExists(paths.configPath)
  let purgedStorage = false
  if (purge) {
    purgedStorage = await pathExists(storagePath)
    await fs.rm(storagePath, { recursive: true, force: true })
  }

  return {
    ok: true,
    service: SERVICE_NAME,
    removedStartup: entryExisted,
    removedConfig,
    purgedStorage,
    storagePreserved: !purge,
    storage: storagePath,
    configPath: paths.configPath,
    startupPath: paths.startupPath
  }
}

function createWin32Adapter (options = {}) {
  return {
    platform: 'win32',
    serviceName: SERVICE_NAME,
    resolveHelperPaths,
    createNotifier,
    installHelper,
    stopHelper,
    getHelperStatus,
    uninstallHelper,
    ...options
  }
}

module.exports = {
  SERVICE_NAME,
  STARTUP_VALUE_NAME,
  RUN_KEY,
  STARTUP_PATH,
  DEFAULT_DAEMON_PATH,
  DEFAULT_NOTIFY_SCRIPT,
  DEFAULT_POWERSHELL,
  POWERSHELL_APP_USER_MODEL_ID,
  resolveHelperPaths,
  summarizeKey,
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
  uninstallHelper,
  createWin32Adapter
}
