import { createError } from '../../src/errors.js'
import { createLinuxAdapter } from './linux.js'
import { createWin32Adapter } from './win32.js'
import { createDarwinAdapter } from './darwin.js'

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

export {
  PLATFORMS,
  getPlatformAdapter
}