const test = require('brittle')
const b4a = require('b4a')
const Hypernotification = require('..')
const { createTestnet, waitFor, delay } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

function blockFor (key, index, patch = {}) {
  return JSON.stringify({
    v: 1,
    id: key + ':' + index,
    time: '2026-01-02T03:04:05.678Z',
    type: 'note',
    title: 'Title ' + index,
    body: '',
    data: {},
    priority: 'normal',
    ...patch
  })
}

test('malformed-remote: invalid/unsupported blocks warn and are skipped, not delivered or replayed', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver = null

  try {
    await sender.ready()
    await sender.listen()
    const key = sender.key

    const invalid = [
      '{not json',
      JSON.stringify({ v: 1, title: 'Old draft', body: 'old' }),
      (() => {
        const doc = JSON.parse(blockFor(key, 2))
        delete doc.type
        return JSON.stringify(doc)
      })(),
      blockFor(key, 3, { id: 'b'.repeat(64) + ':3' }),
      blockFor(key, 4, { time: '2026-02-30T03:04:05.678Z' }),
      blockFor(key, 5, { data: [] }),
      blockFor(key, 6, { priority: 'urgent' }),
      blockFor(key, 7, { type: ' bad' }),
      blockFor(key, 8, { v: 2 }),
      'x'.repeat(16385)
    ]

    for (let i = 0; i < invalid.length; i++) {
      t.ok(invalid[i] !== undefined)
      await sender._core.append(b4a.from(invalid[i], 'utf8'))
    }

    const valid = await sender.send({
      type: 'note',
      title: 'Valid after bad blocks',
      body: 'Still works'
    })
    t.is(valid.id, key + ':' + invalid.length)

    receiver = new Hypernotification(dir + '/receiver', {
      key,
      dht: net.createNode()
    })
    const warnings = []
    const notifications = []
    receiver.on('warning', (warning) => warnings.push(warning))
    receiver.on('notification', (notification) => notifications.push(notification))

    await receiver.ready()
    await receiver.listen()
    await waitFor(() => notifications.length === 1 && warnings.length === invalid.length, {
      timeout: 30000,
      message: 'warnings and valid notification'
    })

    t.alike(
      warnings.map((w) => w.index),
      invalid.map((_, i) => i)
    )
    t.is(warnings[0].code, 'INVALID_JSON')
    t.is(warnings[1].code, 'INVALID_FORMAT')
    t.is(warnings[2].code, 'INVALID_FORMAT')
    t.is(warnings[3].code, 'ID_MISMATCH')
    t.is(warnings[4].code, 'INVALID_TIME')
    t.is(warnings[5].code, 'INVALID_DATA')
    t.is(warnings[6].code, 'INVALID_PRIORITY')
    t.is(warnings[7].code, 'INVALID_TYPE')
    t.is(warnings[8].code, 'UNSUPPORTED_VERSION')
    t.is(warnings[9].code, 'OVERSIZED_BLOCK')
    t.ok(warnings.every((w) => typeof w.message === 'string'))

    t.alike(notifications.map((n) => n.id), [valid.id])
    t.is(await receiver.unreadCount(), 1)
    const listed = await receiver.list()
    t.alike(listed.map((n) => n.id), [valid.id])

    let skippedError = null
    try {
      await receiver.markAsRead(key + ':0')
    } catch (err) {
      skippedError = err
    }
    t.is(skippedError && skippedError.code, 'NOTIFICATION_NOT_FOUND')

    await receiver.markAsRead(valid.id)
    await receiver.close()

    receiver = new Hypernotification(dir + '/receiver', {
      key,
      dht: net.createNode()
    })
    const warnings2 = []
    const notifications2 = []
    receiver.on('warning', (w) => warnings2.push(w))
    receiver.on('notification', (n) => notifications2.push(n))
    await receiver.ready()
    await receiver.listen()
    await delay(500)

    t.is(warnings2.length, 0)
    t.is(notifications2.length, 0)
    t.is(await receiver.unreadCount(), 0)
    const listed2 = await receiver.list()
    t.alike(listed2.map((n) => n.id), [valid.id])
    t.is(listed2[0].read, true)
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
