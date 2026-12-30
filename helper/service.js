'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { createError } = require('../src/errors')
const { validateHelperConfig, loadHelperConfig } = require('./config')
const {
  validateAppId,
  validateIdentityInput,
  validateIconFile,
  isCustomIdentity
} = require('./identity')
const { validateDaemonEnv } = require('./runtime')

const SERVICE_NAME = 'hypernotification-helper'
const UNIT_NAME = SERVICE_NAME + '.service'
const DEFAULT_DAEMON_PATH = path.resolve(__dirname, 'daemon.js')
const INSTALL_FIELDS = new Set(['key', 'types', 'appStorage', 'appId', 'appName', 'icon'])
const CONTROL_CHARS = /[\x00-\x1f\x7f]/

function resolveHelperPaths (options = {}) {
  const env = options.env || process.env
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  let home
  let configHome
  let dataHome

  if (env.HYPERNOTIFICATION_HELPER_HOME) {
    home = path.resolve(env.HYPERNOTIFICATION_HELPER_HOME)
    configHome = path.join(home, '.config')
    dataHome = path.join(home, '.local', 'share')
  } else {
    home = env.HOME ? path.resolve(env.HOME) : os.homedir()
    configHome = env.XDG_CONFIG_HOME
      ? path.resolve(env.XDG_CONFIG_HOME)
      : path.join(home, '.config')
    dataHome = env.XDG_DATA_HOME
      ? path.resolve(env.XDG_DATA_HOME)
      : path.join(home, '.local', 'share')
  }

  const baseConfigDir = path.join(configHome, SERVICE_NAME)
  const baseDataDir = path.join(dataHome, SERVICE_NAME)
  const configDir = appId ? path.join(baseConfigDir, 'apps', appId) : baseConfigDir
  const dataDir = appId ? path.join(baseDataDir, 'apps', appId) : baseDataDir
  const systemdUserDir = path.join(configHome, 'systemd', 'user')
  const unitName = appId ? SERVICE_NAME + '-' + appId + '.service' : UNIT_NAME

  return {
    home,
    configHome,
    dataHome,
    appId: appId || null,
    configDir,
    configPath: path.join(configDir, 'config.json'),
    dataDir,
    storage: path.join(dataDir, 'receiver'),
    iconPath: path.join(dataDir, 'icon.png'),
    systemdUserDir,
    unitName,
    unitPath: path.join(systemdUserDir, unitName)
  }
}

function summarizeKey (key) {
  if (typeof key !== 'string' || key.length < 16) return null
  return key.slice(0, 12) + '...' + key.slice(-4)
}

function quoteSystemdArg (value) {
  const escaped = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%')
    .replace(/\$/g, '$$$$')
  return '"' + escaped + '"'
}

function assertServicePath (name, value) {
  if (typeof value !== 'string' || value.length === 0 || !path.isAbsolute(value)) {
    throw createError('INVALID_SERVICE_OPTIONS', name + ' must be an absolute path')
  }
  if (CONTROL_CHARS.test(value)) {
    throw createError('INVALID_SERVICE_OPTIONS', name + ' must not contain control characters')
  }
}

function buildServiceUnit (options = {}) {
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const configPath = options.configPath
  const daemonEnv = validateDaemonEnv(options.daemonEnv)

  assertServicePath('nodePath', nodePath)
  assertServicePath('daemonPath', daemonPath)
  assertServicePath('configPath', configPath)

  const execStart = [
    quoteSystemdArg(nodePath),
    quoteSystemdArg(daemonPath),
    '--config',
    quoteSystemdArg(configPath)
  ].join(' ')

  const lines = [
    '[Unit]',
    'Description=Hypernotification background helper',
    '',
    '[Service]',
    'Type=simple'
  ]
  for (const [name, value] of Object.entries(daemonEnv)) {
    lines.push('Environment=' + quoteSystemdArg(name + '=' + value))
  }
  lines.push(
    'ExecStart=' + execStart,
    'Restart=on-failure',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  )
  return lines.join('\n')
}

function createSystemctlRunner (options = {}) {
  const command = options.command || 'systemctl'
  const env = options.env || process.env
  const execFileImpl = options.execFile || execFile

  return function runSystemctl (args) {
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

async function rollbackInstall (options) {
  const {
    paths, unitName, iconPath, previousConfigText, previousUnitText, previousIconBuffer,
    unitExisted, enabled, started, runSystemctl
  } = options
  const safeSystemctl = async (args) => {
    try {
      await runSystemctl(args)
    } catch {}
  }
  if (started && !unitExisted) await safeSystemctl(['--user', 'stop', unitName])
  if (enabled && !unitExisted) await safeSystemctl(['--user', 'disable', unitName])
  await restoreFile(paths.unitPath, previousUnitText, 0o644)
  await restoreFile(paths.configPath, previousConfigText, 0o600)
  await restoreFile(iconPath, previousIconBuffer, 0o600, true)
  await safeSystemctl(['--user', 'daemon-reload'])
}

async function loadConfigIfPresent (filePath) {
  try {
    return await loadHelperConfig(filePath)
  } catch (err) {
    if (err && err.code === 'HELPER_CONFIG_NOT_FOUND') return null
    return null
  }
}

async function runSystemctlChecked (args, runSystemctl) {
  let result
  try {
    result = await runSystemctl(args)
  } catch (err) {
    throw createError(
      'SERVICE_COMMAND_FAILED',
      'systemctl ' + args.join(' ') + ' could not run',
      err
    )
  }

  if (!result || result.code !== 0) {
    const detail = result && result.stderr ? ': ' + String(result.stderr).trim() : ''
    throw createError(
      'SERVICE_COMMAND_FAILED',
      'systemctl ' + args.join(' ') + ' failed with code ' + (result ? result.code : 'unknown') + detail
    )
  }
  return result
}

async function tryRunSystemctl (args, runSystemctl) {
  try {
    return await runSystemctl(args)
  } catch {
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
  const runSystemctl = options.runSystemctl || createSystemctlRunner({ env })
  const nodePath = options.nodePath || process.execPath
  const daemonPath = options.daemonPath || DEFAULT_DAEMON_PATH
  const unitName = paths.unitName || UNIT_NAME
  const iconPath = paths.iconPath || path.join(paths.dataDir || path.dirname(paths.storage), 'icon.png')
  const previousConfigText = await readFileIfExists(paths.configPath, 'utf8')
  const previousUnitText = await readFileIfExists(paths.unitPath, 'utf8')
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

  const config = validateHelperConfig(rawConfig)
  const unitText = buildServiceUnit({
    nodePath,
    daemonPath,
    configPath: paths.configPath,
    daemonEnv: options.daemonEnv
  })
  const unitExisted = await pathExists(paths.unitPath)

  await fs.mkdir(paths.configDir, { recursive: true, mode: 0o700 })
  await fs.mkdir(config.storage, { recursive: true, mode: 0o700 })
  await fs.mkdir(paths.systemdUserDir, { recursive: true, mode: 0o755 })
  if (iconBuffer !== null) await writeBinaryFileMode(iconPath, iconBuffer, 0o600)

  await writeFileMode(paths.configPath, JSON.stringify(config, null, 2) + '\n', 0o600)
  await writeFileMode(paths.unitPath, unitText, 0o644)

  let enabled = false
  let started = false
  try {
    await runSystemctlChecked(['--user', 'daemon-reload'], runSystemctl)
    await runSystemctlChecked(['--user', 'enable', unitName], runSystemctl)
    enabled = true
    await runSystemctlChecked(['--user', unitExisted ? 'restart' : 'start', unitName], runSystemctl)
    started = true
  } catch (err) {
    await rollbackInstall({
      paths, unitName, iconPath, previousConfigText, previousUnitText, previousIconBuffer,
      unitExisted, enabled, started, runSystemctl
    })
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
    unitPath: paths.unitPath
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
  const runSystemctl = options.runSystemctl || createSystemctlRunner({ env })
  const unitName = paths.unitName || UNIT_NAME
  const installed = await pathExists(paths.unitPath)

  if (!installed) {
    return {
      stopped: false,
      state: 'not-installed',
      configPath: paths.configPath,
      unitPath: paths.unitPath,
      storage: paths.storage
    }
  }

  await runSystemctlChecked(['--user', 'stop', unitName], runSystemctl)
  return {
    stopped: true,
    state: 'inactive',
    configPath: paths.configPath,
    unitPath: paths.unitPath,
    storage: paths.storage
  }
}

async function getHelperStatus (options = {}) {
  const env = options.env || process.env
  const appId = options.appId !== undefined ? validateAppId(options.appId) : undefined
  const paths = options.paths || resolveHelperPaths({ env, appId })
  const runSystemctl = options.runSystemctl || createSystemctlRunner({ env })
  const unitName = paths.unitName || UNIT_NAME
  const installed = await pathExists(paths.unitPath)
  let state = 'not-installed'

  if (installed) {
    let result = null
    try {
      result = await runSystemctl(['--user', 'is-active', unitName])
    } catch {
      result = null
    }
    const active = result &&
      result.code === 0 &&
      String(result.stdout || '').trim() === 'active'
    state = active ? 'active' : 'inactive'
  }

  let config = null
  let configStatus = 'missing'
  try {
    config = await loadHelperConfig(paths.configPath)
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
    unitPath: paths.unitPath,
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
  const runSystemctl = options.runSystemctl || createSystemctlRunner({ env })
  const unitName = paths.unitName || UNIT_NAME
  const purge = options.purge === true

  let config = null
  try {
    config = await loadHelperConfig(paths.configPath)
  } catch (err) {
    if (err && err.code !== 'HELPER_CONFIG_NOT_FOUND' && purge) {
      throw err
    }
  }

  const storagePath = config ? config.storage : paths.storage
  const unitExisted = await pathExists(paths.unitPath)

  if (unitExisted) {
    await tryRunSystemctl(['--user', 'stop', unitName], runSystemctl)
    await tryRunSystemctl(['--user', 'disable', unitName], runSystemctl)
    await fs.rm(paths.unitPath, { force: true })
    await tryRunSystemctl(['--user', 'daemon-reload'], runSystemctl)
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
    removedUnit: unitExisted,
    removedConfig,
    removedIcon,
    purgedStorage,
    storagePreserved: !purge,
    storage: storagePath,
    configPath: paths.configPath,
    unitPath: paths.unitPath
  }
  if (appId !== undefined) result.appId = appId
  return result
}

module.exports = {
  SERVICE_NAME,
  UNIT_NAME,
  DEFAULT_DAEMON_PATH,
  resolveHelperPaths,
  summarizeKey,
  quoteSystemdArg,
  buildServiceUnit,
  createSystemctlRunner,
  installHelper,
  stopHelper,
  getHelperStatus,
  uninstallHelper
}
