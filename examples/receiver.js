#!/usr/bin/env node
'use strict'

// CommonJS Node example:
//   node examples/receiver.js <sender-key> [type ...]
// Optional environment variable: HYPERNOTIFICATION_STORAGE=<dir>

const path = require('node:path')
const Hypernotification = require('..')

async function main () {
  const key = process.argv[2]
  const types = process.argv
    .slice(3)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean)

  if (!key) {
    console.error('Usage: node examples/receiver.js <sender-key> [type ...]')
    process.exit(1)
  }

  const storage =
    process.env.HYPERNOTIFICATION_STORAGE ||
    path.join(process.cwd(), 'hypernotification-data', 'receiver', key.slice(0, 12))

  const options = { key }
  if (types.length > 0) options.types = types

  const receiver = new Hypernotification(storage, options)

  receiver.on('notification', (notification) => {
    console.log('')
    console.log('[' + notification.priority + '] ' + notification.type + ' — ' + notification.title)
    if (notification.body) console.log(notification.body)
    console.log('id: ' + notification.id + '  time: ' + notification.time)
  })

  receiver.on('warning', (warning) => {
    console.warn('skipped invalid block ' + warning.index + ': ' + warning.code + ' — ' + warning.message)
  })

  await receiver.ready()
  await receiver.listen()

  console.log('Listening for sender key: ' + receiver.key)
  if (types.length > 0) console.log('Selected types: ' + types.join(', '))

  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    await receiver.close()
    console.log('\nClosed.')
    process.exit(0)
  }

  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
