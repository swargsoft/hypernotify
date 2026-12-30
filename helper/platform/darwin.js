'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { createError } = require('../../src/errors')
const { validateHelperConfig, loadHelperConfig } = require('../config')
const {
  validateAppId,
  validateAppName,
  validateIconFile,
  validateIconPathShape,
  validateIdentityInput,
  isCustomIdentity
} = require('../identity')
const { validateDaemonEnv } = require('../runtime')

const SERVICE_NAME = 'hypernotification-helper'
const DEFAULT_DAEMON_PATH = path.resolve(__dirname, '..', 'daemon.js')
const DEFAULT_LAUNCHCTL = '/bin/launchctl'
const DEFAULT_OSASCRIPT = '/usr/bin/osascript'
const INSTALL_FIELDS = new Set(['key', 'types', 'appStorage', 'appId', 'appName', 'icon'])
const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const POPUP_ENV_KEYS = Object.freeze({
  title: 'HYPERNOTIFICATION_POPUP_TITLE',
  body: 'HYPERNOTIFICATION_POPUP_BODY',
  subtitle: 'HYPERNOTIFICATION_POPUP_SUBTITLE'
})
const NOTIFIER_ARGS = Object.freeze([
  '-e',
  'set hnBody to system attribute "' + POPUP_ENV_KEYS.body + '"',
  '-e',
  'set hnTitle to system attribute "' + POPUP_ENV_KEYS.title + '"',
  '-e',
  'set hnSubtitle to system attribute "' + POPUP_ENV_KEYS.subtitle + '"',
  '-e',
  'display notification hnBody with title hnTitle subtitle hnSubtitle'
])

// AppleScript Standard Additions `display notification` accepts only body, title,
// subtitle and sound name. Notification Center attributes the banner to the
// notifying process (here osascript), so a custom sender app name/icon cannot be
// set by this zero-dependency mechanism. `appName` is shown as the subtitle and
// `icon` is stored per app but not displayed.

function resolveHelperPaths (options = {}) {
  const env = options.env || process.env
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const home = env.HYPERNOTIFICATION_HELPER_HOME
    ? path.resolve(env.HYPERNOTIFICATION_HELPER_HOME)
    : path.resolve(env.HOME || os.homedir())
  const configHome = path.join(home, 'Library', 'Application Support')
  const dataHome = configHome
  const launchAgentsDir = path.join(home, 'Library', 'LaunchAgents')

  const baseConfigDir = path.join(configHome, SERVICE_NAME)
  const baseDataDir = path.join(dataHome, SERVICE_NAME)
  const configDir = appId ? path.join(baseConfigDir, 'apps', appId) : baseConfigDir
  const dataDir = appId ? path.join(baseDataDir, 'apps', appId) : baseDataDir
  const label = appId ? SERVICE_NAME + '-' + appId : SERVICE_NAME
  const plistName = label + '.plist'

  return {
    home,
    configHome,
    dataHome,
    launchAgentsDir,
    appId: appId || null,
    configDir,
    configPath: path.join(configDir, 'config.json'),
    dataDir,
    storage: path.join(dataDir, 'receiver'),
    iconPath: path.join(dataDir, 'icon.png'),
    stdoutPath: path.join(dataDir, 'helper.log'),
    stderrPath: path.join(dataDir, 'helper.err.log'),
    label,
    plistName,
    plistPath: path.join(launchAgentsDir, plistName)
  }
}

function summarizeKey (key) {
  if (typeof key !== 'string' || key.length < 16) return null
  return key.slice(0, 12) + '...' + key.slice(-4)
}

function escapeXml (value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function assertServicePath (name, value) {
  if (typeof value !== 'string' || value.length === 0 || !path.isAbsolute(value)) {
    throw createError('INVALID_SERVICE_OPTIONS', name + ' must be an absolute path')
  }
  if (CONTROL_CHARS.test(value)) {
    throw createError('INVALID_SERVICE_OPTIONS', name + ' must not contain control characters')
  }
}

function xmlString (value) {
  return '  <string>' + escapeXml(value) + '</string>'
}

function buildLaunchAgentPlist (options = {}) {
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const configPath = options.configPath
  const label = options.label
  const stdoutPath = options.stdoutPath
  const stderrPath = options.stderrPath
  const daemonEnv = validateDaemonEnv(options.daemonEnv)

  assertServicePath('nodePath', nodePath)
  assertServicePath('daemonPath', daemonPath)
  assertServicePath('configPath', configPath)
  if (typeof label !== 'string' || label.length === 0 || CONTROL_CHARS.test(label)) {
    throw createError('INVALID_SERVICE_OPTIONS', 'label must be a non-empty string without control characters')
  }
  if (stdoutPath !== undefined) assertServicePath('stdoutPath', stdoutPath)
  if (stderrPath !== undefined) assertServicePath('stderrPath', stderrPath)

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    xmlString(label),
    '  <key>ProgramArguments</key>',
    '  <array>',
    xmlString(nodePath),
    xmlString(daemonPath),
    xmlString('--config'),
    xmlString(configPath),
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>'
  ]
  if (stdoutPath !== undefined) {
    lines.push('  <key>StandardOutPath</key>', xmlString(stdoutPath))
  }
  if (stderrPath !== undefined) {
    lines.push('  <key>StandardErrorPath</key>', xmlString(stderrPath))
  }
  const envKeys = Object.keys(daemonEnv)
  if (envKeys.length > 0) {
    lines.push('  <key>EnvironmentVariables</key>', '  <dict>')
    for (const name of envKeys) {
      lines.push('    <key>' + escapeXml(name) + '</key>', '    <string>' + escapeXml(daemonEnv[name]) + '</string>')
    }
    lines.push('  </dict>')
  }
  lines.push('</dict>', '</plist>', '')
  return lines.join('\n')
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
  return ''
}

function buildPopupEnv (notification, identity = {}) {
  return {
    [POPUP_ENV_KEYS.title]: popupTitle(notification),
    [POPUP_ENV_KEYS.body]: popupBody(notification),
    [POPUP_ENV_KEYS.subtitle]: identity && typeof identity.appName === 'string' ? identity.appName : ''
  }
}

function buildNotifierArgs () {
  return [...NOTIFIER_ARGS]
}

function createNotifier (options = {}) {
  const command = typeof options.command === 'string' && options.command.length > 0
    ? options.command
    : DEFAULT_OSASCRIPT
  const spawnImpl = typeof options.spawn === 'function' ? options.spawn : spawn
  const baseEnv = options.env || process.env
  const logger = options.logger || null
  if (options.appId !== undefined) validateAppId(options.appId)
  const appName = options.appName !== undefined ? validateAppName(options.appName) : undefined
  if (options.icon !== undefined) validateIconPathShape(options.icon)
  const identity = appName !== undefined ? { appName } : {}

  if (logger && typeof logger.info === 'function') {
    let line = 'hypernotification helper macOS notifier setting: osascript=' + command
    if (options.appId !== undefined) line += ' appId=' + options.appId
    if (appName !== undefined) line += ' appName=' + appName
    if (options.icon !== undefined) line += ' icon=' + options.icon
    line += ' senderNameIcon=unsupported'
    logger.info(line)
  }

  function logLine (level, message) {
    if (logger && typeof logger[level] === 'function') {
      logger[level]('hypernotification helper macOS notifier ' + level + ': ' + message)
    }
  }

  function notify (notification) {
    const args = buildNotifierArgs()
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
          env
        })
      } catch (err) {
        const message = 'could not start macOS popup notifier: ' + ((err && err.message) || String(err))
        logLine('error', message)
        finish(createError('NOTIFY_FAILED', message, err))
        return
      }

      if (!child || typeof child.once !== 'function') {
        const message = 'macOS popup notifier did not return a process'
        logLine('error', message)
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
        logLine('error', 'macOS popup notifier failed to start: ' + reason + (output ? ': ' + output : ''))
        finish(createError('NOTIFY_FAILED', 'macOS popup notifier failed to start', err))
      })
      child.once('close', (code, signal) => {
        if (settled) return
        const output = combinedOutput()
        if (code === 0) {
          if (output) logLine('error', 'osascript output: ' + output)
          finish(null, { stdout: stdout.trim(), stderr: stderr.trim() })
          return
        }
        const status = signal ? 'signal ' + signal : 'code ' + code
        const message = 'macOS popup notifier exited with ' + status + (output ? ': ' + output : '')
        logLine('error', message)
        finish(createError('NOTIFY_FAILED', message))
      })
    })
  }

  return { notify }
}

function createLaunchctlRunner (options = {}) {
  const command = options.command || DEFAULT_LAUNCHCTL
  const env = options.env || process.env
  const execFileImpl = options.execFile || execFile

  return function runCommand (launchctlCommand, args) {
    return new Promise((resolve, reject) => {
      execFileImpl(command, args, { env, encoding: 'utf8' }, (err, stdout, stderr) => {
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

function resolveUid (options = {}) {
  if (options.uid !== undefined) {
    if (!Number.isSafeInteger(options.uid) || options.uid < 0) {
      throw createError('INVALID_SERVICE_OPTIONS', 'uid must be a non-negative integer')
    }
    return options.uid
  }
  if (typeof process.getuid !== 'function') {
    throw createError('INVALID_SERVICE_OPTIONS', 'could not determine macOS user id')
  }
  return process.getuid()
}

async function runLaunchctlChecked (runCommand, args, description) {
  let result
  try {
    result = await runCommand(DEFAULT_LAUNCHCTL, args)
  } catch (err) {
    throw createError(
      'SERVICE_COMMAND_FAILED',
      'launchctl ' + description + ' could not run',
      err
    )
  }
  if (!result || result.code !== 0) {
    const detail = result && result.stderr ? ': ' + String(result.stderr).trim() : ''
    throw createError(
      'SERVICE_COMMAND_FAILED',
      'launchctl ' + description + ' failed with code ' + (result ? result.code : 'unknown') + detail
    )
  }
  return result
}

async function tryRunLaunchctl (runCommand, args) {
  try {
    return await runCommand(DEFAULT_LAUNCHCTL, args)
  } catch {
    return null
  }
}

async function isLoaded (runCommand, serviceTarget) {
  const result = await tryRunLaunchctl(runCommand, ['print', serviceTarget])
  return Boolean(result && result.code === 0)
}

async function stopLoadedAgent (runCommand, serviceTarget) {
  if (!await isLoaded(runCommand, serviceTarget)) return false
  await runLaunchctlChecked(runCommand, ['bootout', serviceTarget], 'stop LaunchAgent')
  return true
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

async function readFileIfExists (filePath, encoding) {
  try {
    return await fs.readFile(filePath, encoding)
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
}

async function restoreFile (filePath, data, mode, binary = false) {
  if (data === null) {
    await fs.rm(filePath, { force: true })
    return
  }
  if (binary) await writeBinaryFileMode(filePath, data, mode)
  else await writeFileMode(filePath, data, mode)
}

async function loadConfigIfPresent (filePath) {
  try {
    return await loadHelperConfig(filePath, { platform: 'darwin' })
  } catch (err) {
    if (err && err.code === 'HELPER_CONFIG_NOT_FOUND') return null
    return null
  }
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
  const installInput = readInstallInput(input)
  const identity = validateIdentityInput(installInput, { pathApi: path })
  const iconBuffer = identity.iconSource !== undefined
    ? await validateIconFile(identity.iconSource, { pathApi: path })
    : null
  const paths = options.paths || resolveHelperPaths({ env, appId: identity.appId })
  const uid = resolveUid(options)
  const runCommand = options.runCommand || createLaunchctlRunner({ env, execFile: options.execFile })
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const iconPath = paths.iconPath || path.join(paths.dataDir || path.dirname(paths.storage), 'icon.png')
  const serviceTarget = 'gui/' + uid + '/' + paths.label
  const previousConfigText = await readFileIfExists(paths.configPath, 'utf8')
  const previousPlistText = await readFileIfExists(paths.plistPath, 'utf8')
  const previousIconBuffer = await readFileIfExists(iconPath)
  const previousConfig = await loadConfigIfPresent(paths.configPath)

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

  const config = validateHelperConfig(rawConfig, { platform: 'darwin' })
  const plistText = buildLaunchAgentPlist({
    label: paths.label,
    nodePath,
    daemonPath,
    configPath: paths.configPath,
    stdoutPath: paths.stdoutPath,
    stderrPath: paths.stderrPath,
    daemonEnv: options.daemonEnv
  })
  const plistExisted = await pathExists(paths.plistPath)

  if (plistExisted) {
    try {
      await stopLoadedAgent(runCommand, serviceTarget)
    } catch (err) {
      if (await isLoaded(runCommand, serviceTarget)) throw err
    }
  }

  await fs.mkdir(paths.configDir, { recursive: true, mode: 0o700 })
  await fs.mkdir(config.storage, { recursive: true, mode: 0o700 })
  await fs.mkdir(paths.dataDir, { recursive: true, mode: 0o700 })
  await fs.mkdir(paths.launchAgentsDir, { recursive: true, mode: 0o700 })
  if (iconBuffer !== null) await writeBinaryFileMode(iconPath, iconBuffer, 0o600)
  await writeFileMode(paths.configPath, JSON.stringify(config, null, 2) + '\n', 0o600)
  await writeFileMode(paths.plistPath, plistText, 0o600)

  let bootstrapped = false
  try {
    await runLaunchctlChecked(
      runCommand,
      ['bootstrap', 'gui/' + uid, paths.plistPath],
      'bootstrap LaunchAgent'
    )
    bootstrapped = true
  } catch (err) {
    if (bootstrapped) await tryRunLaunchctl(runCommand, ['bootout', serviceTarget])
    await restoreFile(paths.plistPath, previousPlistText, 0o600)
    await restoreFile(paths.configPath, previousConfigText, 0o600)
    await restoreFile(iconPath, previousIconBuffer, 0o600, true)
    if (previousPlistText !== null) {
      await tryRunLaunchctl(runCommand, ['bootstrap', 'gui/' + uid, paths.plistPath])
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
    startupPath: paths.plistPath,
    plistPath: paths.plistPath,
    label: paths.label,
    restarted: plistExisted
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
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, appId })
  const uid = resolveUid(options)
  const runCommand = options.runCommand || createLaunchctlRunner({ env, execFile: options.execFile })
  const serviceTarget = 'gui/' + uid + '/' + paths.label
  const installed = await pathExists(paths.plistPath)

  if (!installed) {
    const result = {
      stopped: false,
      state: 'not-installed',
      configPath: paths.configPath,
      startupPath: paths.plistPath,
      plistPath: paths.plistPath,
      label: paths.label,
      storage: paths.storage
    }
    if (appId !== undefined) result.appId = appId
    return result
  }

  await stopLoadedAgent(runCommand, serviceTarget)
  const result = {
    stopped: true,
    state: 'inactive',
    configPath: paths.configPath,
    startupPath: paths.plistPath,
    plistPath: paths.plistPath,
    label: paths.label,
    storage: paths.storage
  }
  if (appId !== undefined) result.appId = appId
  return result
}

async function getHelperStatus (options = {}) {
  const env = options.env || process.env
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, appId })
  const uid = resolveUid(options)
  const runCommand = options.runCommand || createLaunchctlRunner({ env, execFile: options.execFile })
  const serviceTarget = 'gui/' + uid + '/' + paths.label
  const installed = await pathExists(paths.plistPath)
  let state = 'not-installed'

  if (installed) {
    const result = await tryRunLaunchctl(runCommand, ['print', serviceTarget])
    const active = Boolean(result && result.code === 0 && /^\s*state\s*=\s*running\s*$/m.test(String(result.stdout || '')))
    state = active ? 'active' : 'inactive'
  }

  let config = null
  let configStatus = 'missing'
  try {
    config = await loadHelperConfig(paths.configPath, { platform: 'darwin' })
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
    installed,
    keySummary: config ? summarizeKey(config.key) : null,
    storage: config ? config.storage : paths.storage,
    types: config && config.types !== undefined ? config.types : null,
    appStorage: config && config.appStorage !== undefined ? config.appStorage : null,
    configPath: paths.configPath,
    startupPath: paths.plistPath,
    plistPath: paths.plistPath,
    label: paths.label,
    configStatus
  }
  if (appId !== undefined || (config && config.appId !== undefined)) {
    result.appId = appId !== undefined ? appId : config.appId
    result.appName = config && config.appName !== undefined ? config.appName : null
    result.identity = isCustomIdentity(config) ? 'custom' : 'fallback'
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
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, appId })
  const uid = resolveUid(options)
  const runCommand = options.runCommand || createLaunchctlRunner({ env, execFile: options.execFile })
  const serviceTarget = 'gui/' + uid + '/' + paths.label
  const purge = options.purge === true

  let config = null
  try {
    config = await loadHelperConfig(paths.configPath, { platform: 'darwin' })
  } catch (err) {
    if (err && err.code !== 'HELPER_CONFIG_NOT_FOUND' && purge) {
      throw err
    }
  }

  const storagePath = config ? config.storage : paths.storage
  const plistExisted = await pathExists(paths.plistPath)

  if (plistExisted) {
    await tryRunLaunchctl(runCommand, ['bootout', serviceTarget])
    await fs.rm(paths.plistPath, { force: true })
  }

  const removedConfig = await removeFileIfExists(paths.configPath)
  let removedIcon = false
  if (appId !== undefined && paths.iconPath) {
    removedIcon = await removeFileIfExists(paths.iconPath)
  }
  let purgedStorage = false
  if (purge) {
    purgedStorage = await pathExists(storagePath)
    await fs.rm(storagePath, { recursive: true, force: true })
  }

  const result = {
    ok: true,
    service: SERVICE_NAME,
    removedUnit: plistExisted,
    removedConfig,
    removedIcon,
    purgedStorage,
    storagePreserved: !purge,
    storage: storagePath,
    configPath: paths.configPath,
    startupPath: paths.plistPath,
    plistPath: paths.plistPath,
    label: paths.label
  }
  if (appId !== undefined) result.appId = appId
  return result
}

function createDarwinAdapter (options = {}) {
  return {
    platform: 'darwin',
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
  DEFAULT_DAEMON_PATH,
  DEFAULT_LAUNCHCTL,
  DEFAULT_OSASCRIPT,
  POPUP_ENV_KEYS,
  NOTIFIER_ARGS,
  resolveHelperPaths,
  summarizeKey,
  escapeXml,
  buildLaunchAgentPlist,
  buildPopupEnv,
  buildNotifierArgs,
  createNotifier,
  createLaunchctlRunner,
  installHelper,
  stopHelper,
  getHelperStatus,
  uninstallHelper,
  createDarwinAdapter
}
