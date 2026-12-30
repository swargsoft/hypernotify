#!/usr/bin/env node
'use strict'

const { createError } = require('../src/errors')
const { getPlatformAdapter } = require('./platform')

const USAGE = [
  'Usage:',
  '  node helper/cli.js install --key <64-char-sender-key> [--types type1,type2] [--app-storage <path>]',
  '    [--app-id <id> [--app-name <name>] [--icon <absolute-png-path>]]',
  '  node helper/cli.js stop [--app-id <id>]',
  '  node helper/cli.js status [--app-id <id>]',
  '  node helper/cli.js uninstall [--app-id <id>] [--purge]',
  '  node helper/cli.js help'
].join('\n')

function parseTypesList (value) {
  if (typeof value !== 'string') {
    throw createError('INVALID_CLI_ARGS', '--types requires a comma-separated value')
  }
  if (value.length === 0) return []
  const parts = value.split(',').map((part) => part.trim())
  if (parts.some((part) => part.length === 0)) {
    throw createError('INVALID_CLI_ARGS', '--types must not contain empty entries')
  }
  return parts
}

function takeValue (argv, index, inlineValue, flag) {
  if (inlineValue !== null) return { value: inlineValue, nextIndex: index }
  const next = argv[index + 1]
  if (next === undefined || next.startsWith('--')) {
    throw createError('INVALID_CLI_ARGS', 'missing value for ' + flag)
  }
  return { value: next, nextIndex: index + 1 }
}

function parseCliArgs (argv) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw createError('INVALID_CLI_ARGS', 'missing helper command')
  }

  const command = argv[0]
  if (command === 'help' || command === '--help' || command === '-h') {
    return { command: 'help' }
  }

  if (command === 'install') {
    let key = null
    let types = null
    let appStorage = null
    let appId = null
    let appName = null
    let icon = null
    const seen = new Set()
    const allowed = new Set(['--key', '--types', '--app-storage', '--app-id', '--app-name', '--icon'])

    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i]
      if (typeof arg !== 'string' || !arg.startsWith('--')) {
        throw createError('INVALID_CLI_ARGS', 'unexpected argument for install: ' + arg)
      }

      const eq = arg.indexOf('=')
      const flag = eq === -1 ? arg : arg.slice(0, eq)
      const inlineValue = eq === -1 ? null : arg.slice(eq + 1)

      if (!allowed.has(flag)) {
        throw createError('INVALID_CLI_ARGS', 'unknown install option: ' + flag)
      }
      if (seen.has(flag)) {
        throw createError('INVALID_CLI_ARGS', 'duplicate install option: ' + flag)
      }
      seen.add(flag)

      const taken = takeValue(argv, i, inlineValue, flag)
      i = taken.nextIndex
      if (flag === '--key') key = taken.value
      else if (flag === '--types') types = parseTypesList(taken.value)
      else if (flag === '--app-storage') appStorage = taken.value
      else if (flag === '--app-id') appId = taken.value
      else if (flag === '--app-name') appName = taken.value
      else icon = taken.value
    }

    if (key === null || key.length === 0) {
      throw createError('INVALID_CLI_ARGS', 'install requires --key')
    }
    if (appId === null && (appName !== null || icon !== null)) {
      throw createError('INVALID_CLI_ARGS', '--app-name and --icon require --app-id')
    }

    const result = {
      command: 'install',
      key,
      types: types === null ? null : types,
      appStorage
    }
    if (appId !== null) result.appId = appId
    if (appName !== null) result.appName = appName
    if (icon !== null) result.icon = icon
    return result
  }

  if (command === 'stop' || command === 'status') {
    let appId = null
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i]
      if (typeof arg !== 'string' || !arg.startsWith('--')) {
        throw createError('INVALID_CLI_ARGS', command + ' does not accept argument: ' + arg)
      }
      const eq = arg.indexOf('=')
      const flag = eq === -1 ? arg : arg.slice(0, eq)
      const inlineValue = eq === -1 ? null : arg.slice(eq + 1)
      if (flag !== '--app-id') {
        throw createError('INVALID_CLI_ARGS', 'unknown ' + command + ' option: ' + flag)
      }
      if (appId !== null) {
        throw createError('INVALID_CLI_ARGS', 'duplicate ' + command + ' option: --app-id')
      }
      const taken = takeValue(argv, i, inlineValue, flag)
      i = taken.nextIndex
      appId = taken.value
    }
    const result = { command }
    if (appId !== null) result.appId = appId
    return result
  }

  if (command === 'uninstall') {
    let purge = false
    let appId = null
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i]
      if (typeof arg !== 'string' || !arg.startsWith('--')) {
        throw createError('INVALID_CLI_ARGS', 'unexpected argument for uninstall: ' + arg)
      }
      const eq = arg.indexOf('=')
      const flag = eq === -1 ? arg : arg.slice(0, eq)
      const inlineValue = eq === -1 ? null : arg.slice(eq + 1)
      if (flag === '--purge') {
        if (inlineValue !== null) throw createError('INVALID_CLI_ARGS', '--purge does not accept a value')
        if (purge) throw createError('INVALID_CLI_ARGS', 'duplicate option: --purge')
        purge = true
      } else if (flag === '--app-id') {
        if (appId !== null) throw createError('INVALID_CLI_ARGS', 'duplicate option: --app-id')
        const taken = takeValue(argv, i, inlineValue, flag)
        i = taken.nextIndex
        appId = taken.value
      } else {
        throw createError('INVALID_CLI_ARGS', 'unknown uninstall option: ' + arg)
      }
    }
    const result = { command: 'uninstall', purge }
    if (appId !== null) result.appId = appId
    return result
  }

  throw createError('INVALID_CLI_ARGS', 'unknown helper command: ' + command)
}

function serviceOptions (options) {
  const result = {}
  for (const name of [
    'env',
    'paths',
    'pathApi',
    'runSystemctl',
    'runCommand',
    'spawn',
    'isProcessRunning',
    'nodePath',
    'daemonPath',
    'uid'
  ]) {
    if (options[name] !== undefined) result[name] = options[name]
  }
  return result
}

function printStartup (stdout, result) {
  if (result.unitPath !== undefined) stdout('unit: ' + result.unitPath)
  else if (result.startupPath !== undefined) stdout('startup: ' + result.startupPath)
}

async function runCli (argv, options = {}) {
  const stdout = typeof options.stdout === 'function'
    ? options.stdout
    : (line) => console.log(line)
  const parsed = parseCliArgs(argv)

  if (parsed.command === 'help') {
    stdout(USAGE)
    return { command: 'help', ok: true }
  }

  const adapter = options.adapter || getPlatformAdapter(options.platform || process.platform)
  const shared = serviceOptions(options)

  if (parsed.command === 'install') {
    const input = { key: parsed.key }
    if (parsed.types !== null) input.types = parsed.types
    if (parsed.appStorage !== null) input.appStorage = parsed.appStorage
    if (parsed.appId !== undefined) input.appId = parsed.appId
    if (parsed.appName !== undefined) input.appName = parsed.appName
    if (parsed.icon !== undefined) input.icon = parsed.icon
    const result = await adapter.installHelper(input, shared)
    stdout('Installed hypernotification helper.')
    if (result.appId !== undefined) {
      stdout('app: ' + result.appId)
      if (result.appName !== null && result.appName !== undefined) stdout('app name: ' + result.appName)
      if (result.identity !== undefined) stdout('identity: ' + result.identity)
    }
    stdout('config: ' + result.configPath)
    stdout('storage: ' + result.storage)
    printStartup(stdout, result)
    return result
  }

  if (parsed.command === 'stop') {
    const stopOptions = parsed.appId !== undefined ? { ...shared, appId: parsed.appId } : shared
    const result = await adapter.stopHelper(stopOptions)
    if (result.stopped) stdout('Helper service stopped.')
    else stdout('Helper service is not installed.')
    return result
  }

  if (parsed.command === 'status') {
    const statusOptions = parsed.appId !== undefined ? { ...shared, appId: parsed.appId } : shared
    const result = await adapter.getHelperStatus(statusOptions)
    stdout('state: ' + result.state)
    if (result.appId !== undefined) stdout('app: ' + result.appId)
    if (result.appName !== null && result.appName !== undefined) stdout('app name: ' + result.appName)
    if (result.identity !== undefined) stdout('identity: ' + result.identity)
    if (result.keySummary !== null) stdout('key: ' + result.keySummary)
    if (result.types !== null) {
      stdout('types: ' + (result.types.length === 0 ? '(none)' : result.types.join(',')))
    }
    stdout('storage: ' + result.storage)
    stdout('config: ' + result.configPath + (result.configStatus === 'ok' ? '' : ' (' + result.configStatus + ')'))
    printStartup(stdout, result)
    return result
  }

  if (parsed.command === 'uninstall') {
    const uninstallOptions = { ...shared, purge: parsed.purge }
    if (parsed.appId !== undefined) uninstallOptions.appId = parsed.appId
    const result = await adapter.uninstallHelper(uninstallOptions)
    const removedStartup = Boolean(result.removedUnit || result.removedStartup)
    if (removedStartup || result.removedConfig || result.purgedStorage) {
      stdout('Uninstalled hypernotification helper.')
    } else {
      stdout('Hypernotification helper is not installed.')
    }
    stdout('storage: ' + result.storage + (result.purgedStorage ? ' (removed)' : ' (preserved)'))
    return result
  }

  throw createError('INVALID_CLI_ARGS', 'unknown helper command: ' + parsed.command)
}

async function main () {
  try {
    await runCli(process.argv.slice(2), {
      stdout: (line) => console.log(line),
      stderr: (line) => console.error(line)
    })
  } catch (err) {
    const code = err && err.code ? ' [' + err.code + ']' : ''
    console.error('hypernotification helper: ' + ((err && err.message) || String(err)) + code)
    if (err && err.code === 'INVALID_CLI_ARGS') console.error(USAGE)
    process.exitCode = 1
  }
}

if (require.main === module) {
  main()
}

module.exports = {
  USAGE,
  parseTypesList,
  parseCliArgs,
  runCli
}
