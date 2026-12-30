'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createError } = require('../src/errors')
const { normalizeTypes, validateHelperConfig, loadHelperConfig } = require('./config')
const { validateAppId, validateAppName, validateIconFile, validateIconPathShape } = require('./identity')
const { resolveDaemonEnv } = require('./runtime')
const { quoteSystemdArg } = require('./service')
const { escapeXml } = require('./platform/darwin')
const { getPlatformAdapter } = require('./platform')

const FORWARDED_OPTIONS = [
  'env',
  'paths',
  'pathApi',
  'runSystemctl',
  'runCommand',
  'spawn',
  'isProcessRunning',
  'nodePath',
  'daemonPath',
  'uid',
  'platform'
]
const ENABLE_FIELDS = new Set(['key', 'appId', 'appName', 'icon', 'types', 'appStorage'])
const DISABLE_FIELDS = new Set(['appId', 'purge'])

function readObject (value, name) {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(name + ' must be an object')
  }
  return value
}

function prepare (options) {
  const input = readObject(options, 'options')
  const forwarded = {}
  for (const name of FORWARDED_OPTIONS) {
    if (input[name] !== undefined) forwarded[name] = input[name]
  }
  const daemonEnv = resolveDaemonEnv(input)
  if (daemonEnv !== undefined) forwarded.daemonEnv = daemonEnv
  const adapter = input.adapter || getPlatformAdapter(forwarded.platform || process.platform)
  return { forwarded, adapter, daemonEnv }
}

function platformContext (forwarded, adapter) {
  const platform = forwarded.platform || adapter.platform || process.platform
  const pathApi = forwarded.pathApi || (platform === 'win32' ? path.win32 : path)
  return { platform, pathApi }
}

function readEnableProps (input) {
  const props = readObject(input, 'enable options')
  for (const name of Object.keys(props)) {
    if (!ENABLE_FIELDS.has(name)) {
      throw createError(
        'INVALID_HELPER_CONFIG',
        'unknown enable option: ' + name + ' (allowed: ' + [...ENABLE_FIELDS].join(', ') + ')'
      )
    }
  }
  if (typeof props.key !== 'string' || props.key.length === 0) {
    throw createError('INVALID_HELPER_CONFIG', 'enable requires key: the 64-character hex sender.key from your sender')
  }
  if (!/^[0-9a-fA-F]{64}$/.test(props.key)) {
    throw createError('INVALID_HELPER_CONFIG', 'enable requires key: 64 hex characters from sender.key')
  }
  if (typeof props.appId !== 'string' || props.appId.length === 0) {
    throw createError('INVALID_APP_ID', 'enable requires appId: 1-64 lowercase characters [a-z0-9-]')
  }
  const result = { key: props.key, appId: validateAppId(props.appId) }
  if (props.appName !== undefined) result.appName = validateAppName(props.appName)
  if (props.icon !== undefined) result.icon = props.icon
  if (props.types !== undefined) result.types = normalizeTypes(props.types)
  if (props.appStorage !== undefined) result.appStorage = props.appStorage
  return result
}

function readDisableProps (input) {
  const props = readObject(input, 'disable options')
  for (const name of Object.keys(props)) {
    if (!DISABLE_FIELDS.has(name)) {
      throw createError(
        'INVALID_HELPER_CONFIG',
        'unknown disable option: ' + name + ' (allowed: ' + [...DISABLE_FIELDS].join(', ') + ')'
      )
    }
  }
  const result = {}
  if (props.appId !== undefined) result.appId = validateAppId(props.appId)
  if (props.purge !== undefined) {
    if (typeof props.purge !== 'boolean') {
      throw createError('INVALID_HELPER_CONFIG', 'disable option purge must be a boolean')
    }
    result.purge = props.purge
  }
  return result
}

function typesEqual (left, right) {
  if (left === undefined && right === undefined) return true
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

function configsEqual (left, right) {
  if (!left || !right) return false
  return left.key === right.key &&
    left.storage === right.storage &&
    left.appStorage === right.appStorage &&
    left.appId === right.appId &&
    left.appName === right.appName &&
    left.icon === right.icon &&
    typesEqual(left.types, right.types)
}

async function startupMatchesDaemonEnv (adapter, paths, status, daemonEnv) {
  if (!daemonEnv || Object.keys(daemonEnv).length === 0) return true
  if (adapter.platform === 'win32') {
    return typeof status.startupCommand === 'string' &&
      Boolean(paths.launcherPath) &&
      status.startupCommand.includes(paths.launcherPath)
  }
  let text = ''
  try {
    text = await fs.readFile(adapter.platform === 'darwin' ? paths.plistPath : paths.unitPath, 'utf8')
  } catch {
    return false
  }
  for (const [name, value] of Object.entries(daemonEnv)) {
    if (adapter.platform === 'darwin') {
      const marker = '<key>' + escapeXml(name) + '</key>\\s*<string>' + escapeXml(value) + '</string>'
      if (!new RegExp(marker).test(text)) return false
    } else if (!text.includes('Environment=' + quoteSystemdArg(name + '=' + value))) {
      return false
    }
  }
  return true
}

// One call for app startup: turns notifications on without creating a second
// helper or re-popping old notifications, and applies changed options.
async function enable (input, options) {
  const props = readEnableProps(input)
  const { forwarded, adapter, daemonEnv } = prepare(options)
  const { platform, pathApi } = platformContext(forwarded, adapter)
  const env = forwarded.env || process.env
  const paths = forwarded.paths || adapter.resolveHelperPaths({
    env,
    pathApi,
    appId: props.appId
  })
  const iconPath = paths.iconPath || path.join(
    paths.dataDir || path.dirname(paths.storage),
    'icon.png'
  )
  const iconBuffer = props.icon !== undefined
    ? await validateIconFile(props.icon, { pathApi, platform })
    : null

  const rawDesired = {
    v: 1,
    key: props.key,
    storage: paths.storage
  }
  if (props.types !== undefined) rawDesired.types = props.types
  if (props.appStorage !== undefined) rawDesired.appStorage = props.appStorage
  rawDesired.appId = props.appId
  if (props.appName !== undefined) rawDesired.appName = props.appName
  if (iconBuffer !== null) rawDesired.icon = iconPath
  const desiredConfig = validateHelperConfig(rawDesired, { platform, pathApi })

  let currentConfig = null
  try {
    currentConfig = await loadHelperConfig(paths.configPath, { platform, pathApi })
  } catch {
    currentConfig = null
  }

  let iconMatches = true
  if (iconBuffer !== null) {
    try {
      iconMatches = Buffer.compare(await fs.readFile(iconPath), iconBuffer) === 0
    } catch {
      iconMatches = false
    }
  }

  const status = await adapter.getHelperStatus({ ...forwarded, appId: props.appId })
  const alreadyRunning =
    configsEqual(currentConfig, desiredConfig) &&
    iconMatches &&
    status.state === 'active' &&
    await startupMatchesDaemonEnv(adapter, paths, status, daemonEnv)

  if (alreadyRunning) {
    return { ...status, enabled: true, changed: false }
  }

  const installInput = { key: props.key, appId: props.appId }
  if (props.types !== undefined) installInput.types = props.types
  if (props.appStorage !== undefined) installInput.appStorage = props.appStorage
  if (props.appName !== undefined) installInput.appName = props.appName
  if (props.icon !== undefined) installInput.icon = props.icon

  const result = await adapter.installHelper(installInput, forwarded)
  return { ...result, enabled: true, changed: true, state: 'active' }
}

async function disable (input, options) {
  const props = readDisableProps(input)
  const { forwarded, adapter } = prepare(options)
  if (props.appId !== undefined) forwarded.appId = props.appId
  forwarded.purge = props.purge === true
  const result = await adapter.uninstallHelper(forwarded)
  return { ...result, enabled: false }
}

async function install (input, options) {
  const data = readObject(input, 'options')
  const { forwarded, adapter } = prepare(options)
  return adapter.installHelper({ ...data }, forwarded)
}

async function stop (input, options) {
  const data = readObject(input, 'stop options')
  const { forwarded, adapter } = prepare(options)
  if (data.appId !== undefined) forwarded.appId = data.appId
  return adapter.stopHelper(forwarded)
}

async function status (input, options) {
  const data = readObject(input, 'status options')
  const { forwarded, adapter } = prepare(options)
  if (data.appId !== undefined) forwarded.appId = data.appId
  return adapter.getHelperStatus(forwarded)
}

async function uninstall (input, options) {
  const data = readObject(input, 'uninstall options')
  const { forwarded, adapter } = prepare(options)
  if (data.appId !== undefined) forwarded.appId = data.appId
  if (data.purge !== undefined) forwarded.purge = data.purge
  return adapter.uninstallHelper(forwarded)
}

module.exports = {
  enable,
  disable,
  install,
  stop,
  status,
  uninstall
}
