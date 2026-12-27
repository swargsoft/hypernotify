#!/usr/bin/env node
'use strict'

// CommonJS Node example: prints the subscription key, then sends every typed
// line as a notification until you press Ctrl+C.

const path = require('node:path')
const readline = require('node:readline')
const Hypernotification = require('..')

const storage =
  process.env.HYPERNOTIFICATION_STORAGE ||
  path.join(process.cwd(), 'hypernotification-data', 'sender')

async function main () {
  const sender = new Hypernotification(storage)

  await sender.ready()
  await sender.listen()

  console.log('Sender key: ' + sender.key)
  console.log('Share this key with receivers, then type a message and press Enter.')

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
  })

  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    rl.close()
    await sender.close()
    console.log('\nClosed.')
    process.exit(0)
  }

  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  rl.on('line', async (line) => {
    if (closing) return
    const text = line.trim()
    if (!text) return

    try {
      const notification = await sender.send({
        type: 'message',
        title: text.slice(0, 120),
        body: text,
        data: { source: 'terminal-example' }
      })
      console.log('sent ' + notification.id)
    } catch (err) {
      console.error('send failed:', err.code || err.message)
    }
  })

  rl.on('close', () => {
    if (!closing) shutdown()
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
