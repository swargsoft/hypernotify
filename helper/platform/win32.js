'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { createError } = require('../../src/errors')
const { validateHelperConfig, loadHelperConfig } = require('../config')
const {
  validateAppId,
  validateIdentityInput,
  validateIconFile,
  buildAppUserModelId,
  isCustomIdentity
} = require('../identity')
const { validateDaemonEnv, mergeEnv } = require('../runtime')

const SERVICE_NAME = 'hypernotification-helper'
const STARTUP_VALUE_NAME = 'HypernotificationHelper'
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const APP_USER_MODEL_ID_REGISTRY_ROOT = 'HKCU\\Software\\Classes\\AppUserModelId'
const STARTUP_PATH = RUN_KEY + '\\' + STARTUP_VALUE_NAME
const DEFAULT_DAEMON_PATH = path.resolve(__dirname, '..', 'daemon.js')
const DEFAULT_NOTIFY_SCRIPT = path.resolve(__dirname, 'win32-notify.ps1')
const DEFAULT_POWERSHELL = 'powershell.exe'
const POWERSHELL_APP_USER_MODEL_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
const MAX_STARTUP_COMMAND = 260
const INSTALL_FIELDS = new Set(['key', 'types', 'appStorage', 'appId', 'appName', 'icon'])
const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const POPUP_ENV_KEYS = Object.freeze({
  title: 'HYPERNOTIFICATION_POPUP_TITLE',
  body: 'HYPERNOTIFICATION_POPUP_BODY',
  icon: 'HYPERNOTIFICATION_POPUP_ICON',
  APP_USER_MODEL_ID: 'HYPERNOTIFICATION_POPUP_APP_USER_MODEL_ID',
  REQUIRE_IDENTITY: 'HYPERNOTIFICATION_POPUP_REQUIRE_IDENTITY'
})

function resolveHelperPaths (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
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

  const baseConfigDir = pathApi.join(configHome, SERVICE_NAME)
  const baseDataDir = pathApi.join(dataHome, SERVICE_NAME)
  const configDir = appId ? pathApi.join(baseConfigDir, 'apps', appId) : baseConfigDir
  const dataDir = appId ? pathApi.join(baseDataDir, 'apps', appId) : baseDataDir
  const startupValueName = appId ? STARTUP_VALUE_NAME + '-' + appId : STARTUP_VALUE_NAME
  const startupPath = RUN_KEY + '\\' + startupValueName
  const aumid = appId ? buildAppUserModelId(appId) : null
  const identityRegistryKey = aumid ? APP_USER_MODEL_ID_REGISTRY_ROOT + '\\' + aumid : null

  return {
    home,
    configHome,
    dataHome,
    appId: appId || null,
    configDir,
    configPath: pathApi.join(configDir, 'config.json'),
    dataDir,
    storage: pathApi.join(dataDir, 'receiver'),
    pidPath: pathApi.join(dataDir, 'helper.pid'),
    iconPath: pathApi.join(dataDir, 'icon.png'),
    launcherPath: pathApi.join(dataDir, 'start-helper.ps1'),
    registryKey: RUN_KEY,
    startupValueName,
    startupPath,
    aumid,
    identityRegistryKey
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

function buildPopupEnv (notification, identity = {}) {
  const env = {
    [POPUP_ENV_KEYS.title]: popupTitle(notification),
    [POPUP_ENV_KEYS.body]: popupBody(notification),
    [POPUP_ENV_KEYS.icon]: popupIcon(notification)
  }
  if (identity && typeof identity.appUserModelId === 'string' && identity.appUserModelId.length > 0) {
    env[POPUP_ENV_KEYS.APP_USER_MODEL_ID] = identity.appUserModelId
  }
  if (identity && identity.requireIdentity === true) {
    env[POPUP_ENV_KEYS.REQUIRE_IDENTITY] = '1'
  }
  return env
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
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const customIdentity = appId !== undefined && (options.appName !== undefined || options.icon !== undefined)
  const customAumid = customIdentity ? buildAppUserModelId(appId) : null
  const settingAumid = customAumid || POWERSHELL_APP_USER_MODEL_ID

  if (logger && typeof logger.info === 'function') {
    let line = 'hypernotification helper Windows notifier setting: powershell=' + command +
      ' appUserModelId=' + settingAumid
    if (customIdentity) {
      line += ' appId=' + appId
      if (typeof options.appName === 'string' && options.appName.length > 0) {
        line += ' appName=' + options.appName
      }
      line += ' fallbackAppUserModelId=' + POWERSHELL_APP_USER_MODEL_ID + ' customIdentity=true'
    }
    line += ' script=' + scriptPath
    logger.info(line)
  }

  function logError (message) {
    if (logger && typeof logger.error === 'function') {
      logger.error('hypernotification helper Windows notifier error: ' + message)
    }
  }

  function logWarning (message) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn('hypernotification helper Windows notifier warning: ' + message)
    }
  }

  function runOnce (notification, identity) {
    const args = buildNotifyArgs({ scriptPath })
    const env = { ...baseEnv, ...buildPopupEnv(notification, identity) }
    return new Promise((resolve, reject) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      const finish = (err, result) => {
        if (settled) return
        settled = true
        if (err) reject(err)
        else resolve(result)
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
          finish(null, { stdout: stdout.trim(), stderr: stderr.trim() })
          return
        }
        const status = signal ? 'signal ' + signal : 'code ' + code
        const message = 'Windows popup notifier exited with ' + status + (output ? ': ' + output : '')
        logError(message)
        finish(createError('NOTIFY_FAILED', message))
      })
    })
  }

  async function notify (notification) {
    if (!customIdentity) {
      await runOnce(notification, null)
      return
    }

    try {
      const result = await runOnce(notification, {
        appUserModelId: customAumid,
        requireIdentity: true
      })
      if (result && result.stderr) {
        throw createError('NOTIFY_FAILED', 'custom identity popup wrote to stderr: ' + result.stderr)
      }
    } catch (err) {
      logWarning(
        'POPUP_IDENTITY_FALLBACK appId=' + appId +
        ' falling back to ' + POWERSHELL_APP_USER_MODEL_ID + ': ' +
        ((err && err.message) || String(err))
      )
      await runOnce(notification, null)
    }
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

function psSingleQuote (value) {
  return "'" + String(value).replace(/'/g, "''") + "'"
}

// Used only when the daemon needs its own environment (for example
// ELECTRON_RUN_AS_NODE=1 from an Electron app). Windows Run values cannot set
// environment variables directly, so the Run value launches this small
// built-in PowerShell wrapper instead of the executable directly.
function buildLauncherScript (options = {}) {
  const pathApi = options.pathApi || path.win32
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const configPath = options.configPath
  const daemonEnv = validateDaemonEnv(options.daemonEnv)

  assertServicePath('nodePath', nodePath, pathApi)
  assertServicePath('daemonPath', daemonPath, pathApi)
  assertServicePath('configPath', configPath, pathApi)

  const lines = ["$ErrorActionPreference = 'Stop'"]
  for (const [name, value] of Object.entries(daemonEnv)) {
    lines.push('$env:' + name + ' = ' + psSingleQuote(value))
  }
  lines.push('& ' + psSingleQuote(nodePath) + ' ' + psSingleQuote(daemonPath) + ' --config ' + psSingleQuote(configPath))
  return lines.join('\r\n') + '\r\n'
}

function buildLauncherStartupCommand (options = {}) {
  const pathApi = options.pathApi || path.win32
  const launcherPath = options.launcherPath
  assertServicePath('launcherPath', launcherPath, pathApi)
  const commandLine = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ' +
    quoteWindowsArg(launcherPath, true)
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

function parseRegistryValues (stdout) {
  const values = {}
  const lines = String(stdout || '').split(/\r?\n/)
  for (const line of lines) {
    const match = line.trim().match(/^(\S+)\s+(REG_\w+)\s+(.*)$/)
    if (!match) continue
    if (match[2].toUpperCase() !== 'REG_SZ') continue
    values[match[1]] = match[3].trim()
  }
  return values
}

async function queryStartupEntry (runCommand, valueName = STARTUP_VALUE_NAME) {
  let result
  try {
    result = await runCommand('reg.exe', ['query', RUN_KEY, '/v', valueName])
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

  const commandLine = parseRegistryQuery(result.stdout, valueName)
  return { exists: commandLine !== null, commandLine }
}

async function queryRegistryKey (runCommand, registryKey) {
  let result
  try {
    result = await runCommand('reg.exe', ['query', registryKey])
  } catch (err) {
    throw createError('SERVICE_COMMAND_FAILED', 'reg.exe query could not run', err)
  }
  if (result && result.code === 1) {
    return { exists: false, values: {} }
  }
  if (!result || result.code !== 0) {
    const detail = result && result.stderr ? ': ' + String(result.stderr).trim() : ''
    throw createError(
      'SERVICE_COMMAND_FAILED',
      'reg.exe query failed with code ' + (result ? result.code : 'unknown') + detail
    )
  }
  return { exists: true, values: parseRegistryValues(result.stdout) }
}

async function syncWindowsIdentity (runCommand, paths, config) {
  if (!paths.identityRegistryKey) return
  const registryKey = paths.identityRegistryKey
  const custom = isCustomIdentity(config)

  try {
    if (custom) {
      const existing = await queryRegistryKey(runCommand, registryKey)
      if (existing.exists) {
        await runCommandChecked(
          runCommand,
          'reg.exe',
          ['delete', registryKey, '/f'],
          'replace app identity'
        )
      }
      if (config.appName !== undefined) {
        await runCommandChecked(
          runCommand,
          'reg.exe',
          ['add', registryKey, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', config.appName, '/f'],
          'register app display name'
        )
      }
      if (config.icon !== undefined) {
        await runCommandChecked(
          runCommand,
          'reg.exe',
          ['add', registryKey, '/v', 'IconUri', '/t', 'REG_SZ', '/d', config.icon, '/f'],
          'register app icon'
        )
      }
      const readback = await queryRegistryKey(runCommand, registryKey)
      if (!readback.exists) {
        throw new Error('identity registry key is missing after write')
      }
      if (config.appName !== undefined && readback.values.DisplayName !== config.appName) {
        throw new Error('DisplayName readback mismatch')
      }
      if (config.icon !== undefined && readback.values.IconUri !== config.icon) {
        throw new Error('IconUri readback mismatch')
      }
      return
    }

    const existing = await queryRegistryKey(runCommand, registryKey)
    if (existing.exists) {
      await runCommandChecked(
        runCommand,
        'reg.exe',
        ['delete', registryKey, '/f'],
        'remove obsolete app identity'
      )
    }
  } catch (err) {
    try {
      await runCommand('reg.exe', ['delete', registryKey, '/f'])
    } catch {}
    if (err && err.code === 'POPUP_IDENTITY_FAILED') throw err
    throw createError(
      'POPUP_IDENTITY_FAILED',
      'could not register Windows app identity: ' + ((err && err.message) || String(err)),
      err
    )
  }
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

async function writeBinaryFileMode (filePath, data, mode) {
  await fs.writeFile(filePath, data, { mode })
  await fs.chmod(filePath, mode)
}

async function loadConfigIfPresent (filePath, options) {
  try {
    return await loadHelperConfig(filePath, options)
  } catch (err) {
    if (err && err.code === 'HELPER_CONFIG_NOT_FOUND') return null
    return null
  }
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
  const installInput = readInstallInput(input)
  const identity = validateIdentityInput(installInput, { pathApi })
  const iconBuffer = identity.iconSource !== undefined
    ? await validateIconFile(identity.iconSource, { pathApi })
    : null
  const paths = options.paths || resolveHelperPaths({ env, pathApi, appId: identity.appId })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })
  const spawnImpl = options.spawn || spawn
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const daemonEnv = validateDaemonEnv(options.daemonEnv)
  const hasDaemonEnv = Object.keys(daemonEnv).length > 0
  const iconPath = paths.iconPath || pathApi.join(paths.dataDir || pathApi.dirname(paths.storage), 'icon.png')
  const launcherPath = paths.launcherPath || pathApi.join(paths.dataDir || pathApi.dirname(paths.storage), 'start-helper.ps1')
  const previousConfig = await loadConfigIfPresent(paths.configPath, { platform: 'win32', pathApi })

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
  if (identity.appId !== undefined) rawConfig.appId = identity.appId
  if (identity.appName !== undefined) rawConfig.appName = identity.appName
  if (iconBuffer !== null) rawConfig.icon = iconPath

  const config = validateHelperConfig(rawConfig, { platform: 'win32', pathApi })
  const commandLine = hasDaemonEnv
    ? buildLauncherStartupCommand({ launcherPath, pathApi })
    : buildStartupCommand({
      nodePath,
      daemonPath,
      configPath: paths.configPath,
      pathApi
    })
  const launcherScript = hasDaemonEnv
    ? buildLauncherScript({ nodePath, daemonPath, configPath: paths.configPath, daemonEnv, pathApi })
    : null

  const existing = await queryStartupEntry(runCommand, paths.startupValueName)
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

  let iconWritten = false
  if (iconBuffer !== null) {
    await writeBinaryFileMode(iconPath, iconBuffer, 0o600)
    iconWritten = true
  }

  if (identity.appId !== undefined) {
    try {
      await syncWindowsIdentity(runCommand, paths, config)
    } catch (err) {
      if (iconWritten) await fs.rm(iconPath, { force: true })
      throw err
    }
  }

  let startupWritten = false
  let launcherWritten = false
  try {
    if (launcherScript !== null) {
      await writeFileMode(launcherPath, launcherScript, 0o600)
      launcherWritten = true
    }
    await writeFileMode(paths.configPath, JSON.stringify(config, null, 2) + '\n', 0o600)
    await runCommandChecked(
      runCommand,
      'reg.exe',
      ['add', RUN_KEY, '/v', paths.startupValueName, '/t', 'REG_SZ', '/d', commandLine, '/f'],
      'register login startup'
    )
    startupWritten = true

    const pid = await startDaemon({
      nodePath,
      daemonPath,
      env: mergeEnv(env, daemonEnv),
      spawn: spawnImpl
    }, paths)
    await writeFileMode(paths.pidPath, String(pid), 0o600)
  } catch (err) {
    if (identity.appId !== undefined) {
      if (paths.identityRegistryKey) {
        try {
          await runCommand('reg.exe', ['delete', paths.identityRegistryKey, '/f'])
        } catch {}
      }
      if (iconWritten) await fs.rm(iconPath, { force: true })
      if (launcherWritten) await fs.rm(launcherPath, { force: true })
      await fs.rm(paths.configPath, { force: true })
      if (startupWritten) {
        try {
          await runCommand('reg.exe', ['delete', RUN_KEY, '/v', paths.startupValueName, '/f'])
        } catch {}
      }
    }
    throw err
  }

  if (identity.appId !== undefined && iconBuffer === null && previousConfig && previousConfig.icon) {
    await fs.rm(iconPath, { force: true })
  }

  const result = {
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
  if (identity.appId !== undefined) {
    result.appId = config.appId
    result.appName = config.appName !== undefined ? config.appName : null
    result.identity = isCustomIdentity(config) ? 'custom' : 'fallback'
  }
  return result
}

async function stopHelper (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, pathApi, appId })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })

  const entry = await queryStartupEntry(runCommand, paths.startupValueName)
  if (!entry.exists) {
    const result = {
      stopped: false,
      state: 'not-installed',
      configPath: paths.configPath,
      startupPath: paths.startupPath,
      storage: paths.storage
    }
    if (appId !== undefined) result.appId = appId
    return result
  }

  await stopRunningProcess({
    runCommand,
    isProcessRunning: options.isProcessRunning
  }, paths)

  const result = {
    stopped: true,
    state: 'inactive',
    configPath: paths.configPath,
    startupPath: paths.startupPath,
    storage: paths.storage
  }
  if (appId !== undefined) result.appId = appId
  return result
}

async function getHelperStatus (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, pathApi, appId })
  const runCommand = options.runCommand || createWindowsCommandRunner({ env })
  const isProcessRunning = typeof options.isProcessRunning === 'function'
    ? options.isProcessRunning
    : defaultIsProcessRunning

  let entry = { exists: false, commandLine: null }
  try {
    entry = await queryStartupEntry(runCommand, paths.startupValueName)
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

  const result = {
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
  if (appId !== undefined || (config && config.appId !== undefined)) {
    result.appId = appId !== undefined ? appId : config.appId
    result.appName = config && config.appName !== undefined ? config.appName : null
    result.identity = isCustomIdentity(config) ? 'custom' : 'fallback'
    if (isCustomIdentity(config)) result.aumid = paths.aumid
  }
  return result
}

async function removeFileIfExists (filePath) {
  const existed = await pathExists(filePath)
  if (existed) await fs.rm(filePath, { force: true })
  return existed
}

async function uninstallHelper (options = {}) {
  const env = options.env || process.env
  const pathApi = options.pathApi || path.win32
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, pathApi, appId })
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
  const entry = await queryStartupEntry(runCommand, paths.startupValueName)
  const entryExisted = entry.exists

  if (entryExisted) {
    await stopRunningProcess({
      runCommand,
      isProcessRunning: options.isProcessRunning
    }, paths)
    await runCommandChecked(
      runCommand,
      'reg.exe',
      ['delete', RUN_KEY, '/v', paths.startupValueName, '/f'],
      'remove login startup'
    )
  }

  let removedIdentity = false
  if (appId !== undefined && paths.identityRegistryKey) {
    const identityEntry = await queryRegistryKey(runCommand, paths.identityRegistryKey)
    if (identityEntry.exists) {
      await runCommandChecked(
        runCommand,
        'reg.exe',
        ['delete', paths.identityRegistryKey, '/f'],
        'remove app identity'
      )
      removedIdentity = true
    }
  }

  const removedConfig = await removeFileIfExists(paths.configPath)
  let removedIcon = false
  if (appId !== undefined && paths.iconPath) {
    removedIcon = await removeFileIfExists(paths.iconPath)
  }
  if (paths.launcherPath) await removeFileIfExists(paths.launcherPath)
  let purgedStorage = false
  if (purge) {
    purgedStorage = await pathExists(storagePath)
    await fs.rm(storagePath, { recursive: true, force: true })
  }

  const result = {
    ok: true,
    service: SERVICE_NAME,
    removedStartup: entryExisted,
    removedIdentity,
    removedConfig,
    removedIcon,
    purgedStorage,
    storagePreserved: !purge,
    storage: storagePath,
    configPath: paths.configPath,
    startupPath: paths.startupPath
  }
  if (appId !== undefined) result.appId = appId
  return result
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
  APP_USER_MODEL_ID_REGISTRY_ROOT,
  POPUP_ENV_KEYS,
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
  buildLauncherScript,
  buildLauncherStartupCommand,
  createWindowsCommandRunner,
  parseRegistryQuery,
  parseRegistryValues,
  installHelper,
  stopHelper,
  getHelperStatus,
  uninstallHelper,
  createWin32Adapter
}
