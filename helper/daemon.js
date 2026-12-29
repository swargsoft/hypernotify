'use strict'

const Hypernotification = require('..')
const { validateHelperConfig, loadHelperConfig } = require('./config')
const { getPlatformAdapter } = require('./platform')

function defaultLogger () {
  return {
    info: (...args) => console.log(...args),
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args)
  }
}

async function startHelper (rawConfig, options = {}) {
  const config = validateHelperConfig(rawConfig)
  const logger = options.logger || defaultLogger()
  let notify
  if (typeof options.notifier === 'function') {
    notify = options.notifier
  } else {
    const adapter = options.adapter || getPlatformAdapter(options.platform || process.platform)
    const notifierOptions = options.notifierOptions || {}
    const identityOptions = {}
    if (config.appId !== undefined) {
      identityOptions.appId = config.appId
      if (config.appName !== undefined) identityOptions.appName = config.appName
      if (config.icon !== undefined) identityOptions.icon = config.icon
    }
    const defaultNotifier = adapter.createNotifier({
      ...identityOptions,
      ...notifierOptions,
      logger: notifierOptions.logger || logger
    })
    notify = (notification) => defaultNotifier.notify(notification)
  }

  const instanceOptions = { key: config.key }
  if (config.types !== undefined) instanceOptions.types = config.types

  let dht = null
  if (typeof options.createDht === 'function') {
    dht = options.createDht()
    if (dht) instanceOptions.dht = dht
  }

  const instance = new Hypernotification(config.storage, instanceOptions)
  let closing = false
  let closePromise = null
  const pendingPopups = new Set()

  instance.on('notification', (notification) => {
    if (closing) return
    let result
    try {
      result = notify(notification)
    } catch (err) {
      if (typeof logger.warn === 'function') {
        logger.warn('hypernotification helper popup failed: ' + ((err && err.message) || String(err)))
      }
      return
    }

    if (result && typeof result.then === 'function') {
      const pending = Promise.resolve(result).catch((err) => {
        if (typeof logger.warn === 'function') {
          logger.warn('hypernotification helper popup failed: ' + ((err && err.message) || String(err)))
        }
      })
      pendingPopups.add(pending)
      pending.finally(() => pendingPopups.delete(pending)).catch(() => {})
    }
  })

  instance.on('warning', (warning) => {
    if (typeof logger.warn === 'function') {
      const index = warning && warning.index !== undefined ? warning.index : '?'
      const code = warning && warning.code ? warning.code : 'UNKNOWN'
      const message = warning && warning.message ? warning.message : 'invalid block'
      logger.warn('hypernotification helper skipped block ' + index + ' (' + code + '): ' + message)
    }
  })

  try {
    await instance.ready()
    if (typeof options.onReady === 'function') await options.onReady(instance)
    await instance.listen()
  } catch (err) {
    await instance.close().catch(() => {})
    throw err
  }

  function close () {
    if (closePromise !== null) return closePromise
    closing = true
    closePromise = (async () => {
      await instance.close()
      while (pendingPopups.size > 0) {
        await Promise.allSettled([...pendingPopups])
      }
    })()
    return closePromise
  }

  return {
    key: instance.key,
    storage: config.storage,
    instance,
    close
  }
}

function parseArgs (argv) {
  let configPath = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--config' || arg === '-c') {
      configPath = argv[++i]
      if (!configPath) throw new Error('missing value for ' + arg)
    } else if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length)
    } else {
      throw new Error('unknown argument: ' + arg)
    }
  }
  if (!configPath) throw new Error('usage: node helper/daemon.js --config <path>')
  return { configPath }
}

async function main () {
  const { configPath } = parseArgs(process.argv.slice(2))
  const config = await loadHelperConfig(configPath)
  const logger = defaultLogger()
  const helper = await startHelper(config, { logger })

  if (typeof logger.info === 'function') {
    logger.info('hypernotification helper listening for ' + helper.key)
  }

  let stopping = false
  const shutdown = async (signal) => {
    if (stopping) return
    stopping = true
    try {
      await helper.close()
      process.exit(0)
    } catch (err) {
      if (typeof logger.error === 'function') logger.error(err)
      process.exit(1)
    }
  }

  process.once('SIGINT', () => { shutdown('SIGINT') })
  process.once('SIGTERM', () => { shutdown('SIGTERM') })
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err)
    process.exit(1)
  })
}

module.exports = {
  startHelper,
  parseArgs
}
