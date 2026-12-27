const test = require('brittle')
const Hypernotification = require('..')
const { createTestnet, waitFor, delay } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

test('several-receivers: live recipients, late joiner, and shared history', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  const receivers = []

  try {
    await sender.ready()
    await sender.listen()

    const makeReceiver = async (name) => {
      const receiver = new Hypernotification(dir + '/' + name, {
        key: sender.key,
        dht: net.createNode()
      })
      const events = []
      receiver.on('notification', (n) => events.push(n))
      await receiver.ready()
      await receiver.listen()
      receivers.push(receiver)
      return { receiver, events }
    }

    const one = await makeReceiver('one')
    const two = await makeReceiver('two')
    const three = await makeReceiver('three')

    const n0 = await sender.send({ type: 'note', title: 'n0' })
    const n1 = await sender.send({ type: 'note', title: 'n1' })

    await waitFor(
      () => one.events.length === 2 && two.events.length === 2 && three.events.length === 2,
      { timeout: 30000, message: 'three live receivers' }
    )

    const four = await makeReceiver('four')
    await waitFor(() => four.events.length === 2, {
      timeout: 30000,
      message: 'late receiver catch-up'
    })

    const n2 = await sender.send({ type: 'note', title: 'n2' })
    await waitFor(
      () =>
        one.events.length === 3 &&
        two.events.length === 3 &&
        three.events.length === 3 &&
        four.events.length === 3,
      { timeout: 30000, message: 'live message to all four receivers' }
    )

    for (const item of [one, two, three, four]) {
      t.alike(item.events.map((n) => n.id), [n0.id, n1.id, n2.id])
      t.is(await item.receiver.unreadCount(), 3)
    }
  } finally {
    for (const receiver of receivers) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('several-receivers: peer with a copy serves catch-up while sender is offline', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  let sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let a = null
  let b = null

  try {
    await sender.ready()
    await sender.listen()
    const key = sender.key

    a = new Hypernotification(dir + '/a', { key, dht: net.createNode() })
    const aEvents = []
    a.on('notification', (n) => aEvents.push(n))
    await a.ready()
    await a.listen()

    const sent = []
    for (let i = 0; i < 3; i++) {
      sent.push(await sender.send({ type: 'note', title: 'history ' + i }))
    }
    await waitFor(() => aEvents.length === 3, {
      timeout: 30000,
      message: 'receiver A receives history'
    })

    await sender.close()
    sender = null

    b = new Hypernotification(dir + '/b', { key, dht: net.createNode() })
    const bEvents = []
    b.on('notification', (n) => bEvents.push(n))
    await b.ready()
    await b.listen()

    await waitFor(() => bEvents.length === 3, {
      timeout: 30000,
      message: 'receiver B catch-up from receiver A'
    })
    t.alike(bEvents.map((n) => n.id), sent.map((n) => n.id))

    sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender.ready()
    t.is(sender.key, key)
    await sender.listen()
    const live = await sender.send({ type: 'note', title: 'after return' })

    await waitFor(
      () => aEvents.length === 4 && bEvents.length === 4,
      { timeout: 30000, message: 'returning sender reaches existing receivers' }
    )
    t.alike(aEvents.map((n) => n.id), [...sent, live].map((n) => n.id))
    t.alike(bEvents.map((n) => n.id), [...sent, live].map((n) => n.id))
  } finally {
    if (b) await b.close().catch(() => {})
    if (a) await a.close().catch(() => {})
    if (sender) await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('several-receivers: missing blocks are unavailable when every copy holder is offline', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  let sender = null
  let receiver = null

  try {
    sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender.ready()
    await sender.listen()
    const key = sender.key
    await sender.send({ type: 'note', title: 'unreachable' })
    await sender.close()
    sender = null

    receiver = new Hypernotification(dir + '/receiver', { key, dht: net.createNode() })
    const events = []
    receiver.on('notification', (n) => events.push(n))
    await receiver.ready()
    await receiver.listen()
    await delay(1000)

    t.is(events.length, 0)
    t.is(await receiver.unreadCount(), 0)
    t.alike(await receiver.list(), [])
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    if (sender) await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
