'use strict'

const { createError } = require('../src/errors')

const ELECTRON_RUN_AS_NODE = 'ELECTRON_RUN_AS_NODE'
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const CONTROL_CHARS = /[\x00-\x1f\x7f]/

// Electron docs: ELECTRON_RUN_AS_NODE starts the Electron executable as a normal
// Node.js process, so the helper daemon can use process.execPath inside an
// Electron app. It is set only in the background daemon's environment, never in
// the Electron app process itself. If the app's runAsNode fuse is disabled,
// Electron ignores this variable and the daemon cannot run.
function isElectron (versions = process.versions) {
  return Boolean(versions && versions.electron)
}

function validateDaemonEnv (env) {
  if (env === undefined || env === null) return {}
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw createError('INVALID_SERVICE_OPTIONS', 'daemonEnv must be an object of string values')
  }
  const result = {}
  for (const name of Object.keys(env)) {
    if (!ENV_NAME_PATTERN.test(name)) {
      throw createError('INVALID_SERVICE_OPTIONS', 'invalid daemonEnv variable name: ' + name)
    }
    const value = env[name]
    if (typeof value !== 'string' || CONTROL_CHARS.test(value)) {
      throw createError(
        'INVALID_SERVICE_OPTIONS',
        'daemonEnv value must be a string without control characters: ' + name
      )
    }
    result[name] = value
  }
  return result
}

function resolveDaemonEnv (options = {}) {
  const provided = validateDaemonEnv(options.daemonEnv)
  if (isElectron(options.versions) && provided[ELECTRON_RUN_AS_NODE] === undefined) {
    return { ...provided, [ELECTRON_RUN_AS_NODE]: '1' }
  }
  return Object.keys(provided).length > 0 ? provided : undefined
}

function mergeEnv (env, daemonEnv) {
  if (!daemonEnv || Object.keys(daemonEnv).length === 0) return env
  return { ...env, ...daemonEnv }
}

module.exports = {
  ELECTRON_RUN_AS_NODE,
  isElectron,
  validateDaemonEnv,
  resolveDaemonEnv,
  mergeEnv
}
