const test = require('brittle')
const { createTestnet, waitForEvent } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')
const Hypernotification = require('..')

test('send-receive: live send and receive full v1 notifications', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const senderDir = dir + '/sender'
  const receiverDir = dir + '/receiver'

  const sender = new Hypernotification(senderDir, { dht: net.createNode() })
  let receiver

  try {
    await sender.ready()
    t.is(sender.key.length, 64)
    t.ok(/^[0-9a-f]{64}$/.test(sender.key))

    receiver = new Hypernotification(receiverDir, {
      key: sender.key,
      dht: net.createNode()
    })

    const events = []
    receiver.on('notification', (notification) => events.push(notification))

    await receiver.ready()
    t.is(receiver.key, sender.key)
    await sender.listen()
    await receiver.listen()

    const first = await sender.send({
      type: 'build.finished',
      title: 'Build finished',
      body: 'All checks passed.',
      data: { branch: 'main' },
      priority: 'high'
    })
    t.is(first.id, sender.key + ':0')
    t.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(first.time))
    t.absent('v' in first)

    const second = await sender.send({
      type: 'note',
      title: 'Hello'
    })
    t.is(second.id, sender.key + ':1')
    t.is(second.body, '')
    t.alike(second.data, {})
    t.is(second.priority, 'normal')

    await waitForEvent(receiver, 'notification', (n) => n.id === second.id)

    t.is(events.length, 2)
    t.alike(events[0], first)
    t.alike(events[1], second)

    // Sender does not emit own notifications.
    t.is(sender.listenerCount('notification'), 0)

    // Receiver cannot append to the remote notification core.
    let writableError = null
    try {
      await receiver.send({ type: 'note', title: 'Nope' })
    } catch (err) {
      writableError = err
    }
    t.is(writableError && writableError.code, 'NOT_WRITABLE')
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('send-receive: reopening sender storage preserves key and history', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()

  try {
    const sender1 = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender1.ready()
    const key = sender1.key
    const sent = await sender1.send({ type: 'note', title: 'Persisted' })
    await sender1.close()

    const sender2 = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender2.ready()
    t.is(sender2.key, key)
    const next = await sender2.send({ type: 'note', title: 'Second' })
    t.is(next.id, key + ':1')
    const raw = await sender2._core.get(0, { wait: false })
    t.ok(raw.toString('utf8').includes(sent.id))
    await sender2.close()
  } finally {
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
