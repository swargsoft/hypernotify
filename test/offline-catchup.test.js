const test = require('brittle')
const Hypernotification = require('..')
const { createTestnet, waitFor } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

test('offline-catchup: fresh receiver drains backlog in order once sender comes online', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver = null

  try {
    await sender.ready()
    await sender.listen()

    const sent = []
    for (let i = 0; i < 30; i++) {
      sent.push(await sender.send({
        type: i % 2 === 0 ? 'build.finished' : 'note',
        title: 'Notification ' + i,
        body: 'Body ' + i,
        data: { index: i, even: i % 2 === 0 },
        priority: i % 3 === 0 ? 'high' : 'normal'
      }))
    }

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const received = []
    const warnings = []
    receiver.on('notification', (notification) => received.push(notification))
    receiver.on('warning', (warning) => warnings.push(warning))

    await receiver.ready()
    await receiver.listen()

    await waitFor(() => received.length === sent.length, {
      timeout: 30000,
      message: 'offline backlog catch-up'
    })

    t.is(warnings.length, 0)
    t.alike(received.map((n) => n.id), sent.map((n) => n.id))
    t.alike(received[0], sent[0])
    t.alike(received[29], sent[29])
    t.is(await receiver.unreadCount(), 30)
    t.is((await receiver.list({ limit: 100 })).length, 30)
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
