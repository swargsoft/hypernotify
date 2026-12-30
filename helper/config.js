'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { validateType } = require('../src/format')
const { createError } = require('../src/errors')
const { validateIdentityConfig } = require('./identity')

const CONFIG_VERSION = 1
const MAX_TYPES = 128
const ALLOWED_FIELDS = new Set(['v', 'key', 'types', 'storage', 'appStorage', 'appId', 'appName', 'icon'])

function isPlainObject (value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function pathContext (options = {}) {
  const platform = options.platform || process.platform
  const pathApi = options.pathApi || (platform === 'win32' ? path.win32 : (options.platform ? path.posix : path))
  return {
    platform,
    pathApi,
    windows: platform === 'win32'
  }
}

function isAbsolutePath (value, pathApi) {
  return typeof value === 'string' && value.length > 0 && pathApi.isAbsolute(value)
}

function normalizeResolvedPath (value, context) {
  let resolved = context.pathApi.resolve(value)
  if (context.windows) {
    const root = context.pathApi.parse(resolved).root
    while (resolved.length > root.length && /[\\/]$/.test(resolved)) {
      resolved = resolved.slice(0, -1)
    }
  }
  return resolved
}

function isNested (parent, child, context) {
  const left = context.windows ? parent.toLowerCase() : parent
  const right = context.windows ? child.toLowerCase() : child
  const rel = context.pathApi.relative(left, right)
  const parentRef = '..' + context.pathApi.sep
  return rel === '' || (!rel.startsWith(parentRef) && rel !== '..' && !context.pathApi.isAbsolute(rel))
}

function assertDistinctStorage (storage, appStorage, options = {}) {
  const context = pathContext(options)
  if (!isAbsolutePath(storage, context.pathApi)) {
    throw createError('INVALID_HELPER_CONFIG', 'helper storage must be an absolute path')
  }

  const resolvedStorage = normalizeResolvedPath(storage, context)
  if (appStorage === undefined) return { storage: resolvedStorage, appStorage: undefined }

  if (!isAbsolutePath(appStorage, context.pathApi)) {
    throw createError('INVALID_HELPER_CONFIG', 'appStorage must be an absolute path')
  }

  const resolvedApp = normalizeResolvedPath(appStorage, context)
  if (isNested(resolvedStorage, resolvedApp, context) || isNested(resolvedApp, resolvedStorage, context)) {
    throw createError(
      'HELPER_STORAGE_CONFLICT',
      'helper storage and app storage must be separate (not equal or nested)'
    )
  }

  return { storage: resolvedStorage, appStorage: resolvedApp }
}

function normalizeTypes (types) {
  if (!Array.isArray(types)) {
    throw createError('INVALID_HELPER_CONFIG', 'types must be an array')
  }
  if (types.length > MAX_TYPES) {
    throw createError('INVALID_HELPER_CONFIG', 'types must contain at most ' + MAX_TYPES + ' entries')
  }

  const result = []
  const seen = new Set()
  for (const type of types) {
    if (!validateType(type)) {
      throw createError('INVALID_HELPER_CONFIG', 'types contains an invalid notification type')
    }
    if (!seen.has(type)) {
      seen.add(type)
      result.push(type)
    }
  }
  return result
}

function validateHelperConfig (input, options = {}) {
  const context = pathContext(options)
  if (!isPlainObject(input)) {
    throw createError('INVALID_HELPER_CONFIG', 'helper config must be a plain object')
  }
  if (Object.getOwnPropertySymbols(input).length > 0) {
    throw createError('INVALID_HELPER_CONFIG', 'helper config must not contain symbol keys')
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) {
      throw createError('INVALID_HELPER_CONFIG', 'unknown helper config field: ' + key)
    }
  }

  if (input.v !== CONFIG_VERSION) {
    throw createError('INVALID_HELPER_CONFIG', 'helper config v must be ' + CONFIG_VERSION)
  }
  if (typeof input.key !== 'string' || !/^[0-9a-fA-F]{64}$/.test(input.key)) {
    throw createError('INVALID_HELPER_CONFIG', 'helper config key must be 64 hex characters')
  }
  if (!isAbsolutePath(input.storage, context.pathApi)) {
    throw createError('INVALID_HELPER_CONFIG', 'helper config storage must be an absolute path')
  }

  const storage = assertDistinctStorage(input.storage, input.appStorage, context)
  const identity = validateIdentityConfig(input, context)
  const config = {
    v: CONFIG_VERSION,
    key: input.key.toLowerCase(),
    storage: storage.storage
  }

  if (Object.prototype.hasOwnProperty.call(input, 'types') && input.types !== undefined) {
    config.types = normalizeTypes(input.types)
  }
  if (storage.appStorage !== undefined) {
    config.appStorage = storage.appStorage
  }
  if (identity.appId !== undefined) config.appId = identity.appId
  if (identity.appName !== undefined) config.appName = identity.appName
  if (identity.icon !== undefined) config.icon = identity.icon

  return config
}

async function loadHelperConfig (filePath, options = {}) {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw createError('INVALID_HELPER_CONFIG', 'config path must be a non-empty string')
  }

  let text
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw createError('HELPER_CONFIG_NOT_FOUND', 'helper config file not found', err)
    }
    throw createError('INVALID_HELPER_CONFIG', 'could not read helper config file', err)
  }

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw createError('INVALID_HELPER_CONFIG', 'helper config is not valid JSON', err)
  }

  return validateHelperConfig(parsed, options)
}

module.exports = {
  CONFIG_VERSION,
  normalizeTypes,
  validateHelperConfig,
  loadHelperConfig,
  assertDistinctStorage
}
