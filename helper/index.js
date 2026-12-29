'use strict'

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
  'platform'
]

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
  const adapter = input.adapter || getPlatformAdapter(forwarded.platform || process.platform)
  return { forwarded, adapter }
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
  install,
  stop,
  status,
  uninstall
}
