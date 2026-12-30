'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createError } = require('../src/errors')

const MAX_APP_ID_LENGTH = 64
const MAX_APP_NAME_BYTES = 64
const MAX_ICON_BYTES = 1024 * 1024
const APP_USER_MODEL_ID_PREFIX = 'Hypernotification.Helper.'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const APP_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/
const BIDI_AND_LINE_CHARS = /[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const WINDOWS_RESERVED_NAME_CHARS = /[<>:"/\\|?*]/
const DEVICE_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9'
])

function validateAppId (appId) {
  if (typeof appId !== 'string' || appId.length === 0 || appId.length > MAX_APP_ID_LENGTH) {
    throw createError('INVALID_APP_ID', 'appId must be 1-' + MAX_APP_ID_LENGTH + ' lowercase characters')
  }
  if (!APP_ID_PATTERN.test(appId)) {
    throw createError(
      'INVALID_APP_ID',
      'appId must start and end with [a-z0-9] and contain only [a-z0-9-]'
    )
  }
  if (appId === 'default' || DEVICE_NAMES.has(appId)) {
    throw createError('INVALID_APP_ID', 'appId is reserved: ' + appId)
  }
  return appId
}

function validateAppName (appName) {
  if (typeof appName !== 'string' || appName.length === 0) {
    throw createError('INVALID_APP_NAME', 'appName must be a non-empty string')
  }
  if (Buffer.byteLength(appName, 'utf8') > MAX_APP_NAME_BYTES) {
    throw createError('INVALID_APP_NAME', 'appName must be at most ' + MAX_APP_NAME_BYTES + ' UTF-8 bytes')
  }
  if (appName.trim() !== appName) {
    throw createError('INVALID_APP_NAME', 'appName must not have leading or trailing whitespace')
  }
  if (CONTROL_CHARS.test(appName) || BIDI_AND_LINE_CHARS.test(appName)) {
    throw createError('INVALID_APP_NAME', 'appName must not contain control or bidi characters')
  }
  if (WINDOWS_RESERVED_NAME_CHARS.test(appName)) {
    throw createError('INVALID_APP_NAME', 'appName contains reserved characters')
  }
  if (/[. ]$/.test(appName)) {
    throw createError('INVALID_APP_NAME', 'appName must not end with a dot or space')
  }
  const base = appName.split('.')[0].toLowerCase()
  if (DEVICE_NAMES.has(base)) {
    throw createError('INVALID_APP_NAME', 'appName is a reserved Windows device name')
  }
  return appName
}

function validateIconPathShape (icon, options = {}) {
  const pathApi = options.pathApi || (options.platform === 'win32' ? path.win32 : path)
  if (typeof icon !== 'string' || icon.length === 0) {
    throw createError('INVALID_ICON', 'icon must be a non-empty absolute PNG path')
  }
  if (CONTROL_CHARS.test(icon)) {
    throw createError('INVALID_ICON', 'icon path must not contain control characters: ' + icon)
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(icon) || /^file:/i.test(icon)) {
    throw createError('INVALID_ICON', 'icon must be a local file path, not a URL: ' + icon)
  }
  if (!pathApi.isAbsolute(icon)) {
    throw createError('INVALID_ICON', 'icon must be an absolute path: ' + icon)
  }
  if (!icon.endsWith('.png')) {
    throw createError('INVALID_ICON', 'icon must be a .png file: ' + icon)
  }
  return icon
}

async function validateIconFile (icon, options = {}) {
  const pathApi = options.pathApi || (options.platform === 'win32' ? path.win32 : path)
  validateIconPathShape(icon, { pathApi })
  let stat
  try {
    stat = await fs.stat(icon)
  } catch (err) {
    const detail = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      ? 'icon file not found: ' + icon
      : 'icon file could not be read: ' + icon
    throw createError('INVALID_ICON', detail, err)
  }
  if (!stat.isFile()) {
    throw createError('INVALID_ICON', 'icon must be a regular file: ' + icon)
  }
  if (stat.size <= 0) {
    throw createError('INVALID_ICON', 'icon file is empty: ' + icon)
  }
  if (stat.size > MAX_ICON_BYTES) {
    throw createError('INVALID_ICON', 'icon file exceeds ' + MAX_ICON_BYTES + ' bytes: ' + icon)
  }
  let data
  try {
    data = await fs.readFile(icon)
  } catch (err) {
    throw createError('INVALID_ICON', 'icon file could not be read: ' + icon, err)
  }
  if (data.length > MAX_ICON_BYTES) {
    throw createError('INVALID_ICON', 'icon file exceeds ' + MAX_ICON_BYTES + ' bytes: ' + icon)
  }
  if (data.length < PNG_SIGNATURE.length || !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw createError('INVALID_ICON', 'icon file is not a valid PNG image: ' + icon)
  }
  return data
}

function validateIdentityConfig (input, context) {
  const result = {}
  const hasAppId = input.appId !== undefined
  const hasAppName = input.appName !== undefined
  const hasIcon = input.icon !== undefined

  if (!hasAppId) {
    if (hasAppName) {
      throw createError('INVALID_HELPER_CONFIG', 'helper config appName requires appId')
    }
    if (hasIcon) {
      throw createError('INVALID_HELPER_CONFIG', 'helper config icon requires appId')
    }
    return result
  }

  result.appId = validateAppId(input.appId)
  if (hasAppName) result.appName = validateAppName(input.appName)
  if (hasIcon) {
    result.icon = validateIconPathShape(input.icon, { pathApi: context.pathApi })
  }
  return result
}

function buildAppUserModelId (appId) {
  const id = validateAppId(appId)
  const aumid = APP_USER_MODEL_ID_PREFIX + id
  if (aumid.length > 128 || /\s/.test(aumid)) {
    throw createError('INVALID_APP_ID', 'appId cannot produce a valid AppUserModelID')
  }
  return aumid
}

function validateIdentityInput (input, options = {}) {
  const hasAppId = input.appId !== undefined
  const hasAppName = input.appName !== undefined
  const hasIcon = input.icon !== undefined
  if (!hasAppId) {
    if (hasAppName) throw createError('INVALID_HELPER_CONFIG', 'appName requires appId')
    if (hasIcon) throw createError('INVALID_HELPER_CONFIG', 'icon requires appId')
    return {}
  }
  const identity = { appId: validateAppId(input.appId) }
  if (hasAppName) identity.appName = validateAppName(input.appName)
  if (hasIcon) {
    validateIconPathShape(input.icon, { pathApi: options.pathApi })
    identity.iconSource = input.icon
  }
  return identity
}

function isCustomIdentity (identity) {
  return Boolean(identity && identity.appId && (identity.appName !== undefined || identity.icon !== undefined))
}

module.exports = {
  MAX_APP_ID_LENGTH,
  MAX_APP_NAME_BYTES,
  MAX_ICON_BYTES,
  APP_USER_MODEL_ID_PREFIX,
  PNG_SIGNATURE,
  validateAppId,
  validateAppName,
  validateIconPathShape,
  validateIconFile,
  validateIdentityConfig,
  validateIdentityInput,
  buildAppUserModelId,
  isCustomIdentity
}
