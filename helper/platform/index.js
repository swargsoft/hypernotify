'use strict'

const { createError } = require('../../src/errors')
const { createLinuxAdapter } = require('./linux')
const { createWin32Adapter } = require('./win32')
const { createDarwinAdapter } = require('./darwin')

const PLATFORMS = Object.freeze(['linux', 'win32', 'darwin'])
const ADAPTER_FACTORIES = Object.freeze({
  linux: createLinuxAdapter,
  win32: createWin32Adapter,
  darwin: createDarwinAdapter
})

function getPlatformAdapter (platform = process.platform, options = {}) {
  const name = platform || process.platform
  const create = ADAPTER_FACTORIES[name]
  if (!create) {
    throw createError('UNSUPPORTED_PLATFORM', 'unsupported helper platform: ' + name)
  }
  return create(options)
}

module.exports = {
  PLATFORMS,
  getPlatformAdapter
}
