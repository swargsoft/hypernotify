const test = require('brittle')
const Hypernotification = require('..')
const { createTestnet, waitFor } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

test('restart: sender key/history survive, receiver no replay, read state persists', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  let sender = null
  let receiver = null

  try {
    sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender.ready()
    await sender.listen()
    const key = sender.key

    const n0 = await sender.send({ type: 'note', title: 'n0' })
    const n1 = await sender.send({ type: 'note', title: 'n1' })

    receiver = new Hypernotification(dir + '/receiver', {
      key,
      dht: net.createNode()
    })
    const firstEvents = []
    receiver.on('notification', (n) => firstEvents.push(n))
    await receiver.ready()
    await receiver.listen()
    await waitFor(() => firstEvents.length === 2, { message: 'initial two notifications' })
    t.alike(firstEvents.map((n) => n.id), [n0.id, n1.id])
    await receiver.markAsRead(n0.id)
    t.is(await receiver.unreadCount(), 1)
    await receiver.close()
    receiver = null

    await sender.close()
    sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender.ready()
    t.is(sender.key, key)
    await sender.listen()
    const n2 = await sender.send({ type: 'note', title: 'n2' })

    receiver = new Hypernotification(dir + '/receiver', {
      key,
      dht: net.createNode()
    })
    const secondEvents = []
    receiver.on('notification', (n) => secondEvents.push(n))
    await receiver.ready()
    await receiver.listen()
    await waitFor(() => secondEvents.length === 1, { message: 'only offline new notification' })
    t.alike(secondEvents.map((n) => n.id), [n2.id])

    const listed = await receiver.list()
    t.alike(listed.map((n) => n.id), [n2.id, n1.id, n0.id])
    t.alike(listed.map((n) => n.read), [false, false, true])
    t.is(await receiver.unreadCount(), 2)
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    if (sender) await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('restart: close from notification handler persists delivery and read state', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver = null

  try {
    await sender.ready()
    await sender.listen()
    const n0 = await sender.send({ type: 'note', title: 'First' })
    const n1 = await sender.send({ type: 'note', title: 'Second' })

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const received = []
    let markPromise = null
    let handlerDone = null

    receiver.on('notification', (notification) => {
      if (handlerDone) return
      received.push(notification)
      markPromise = receiver.markAsRead(notification.id)
      const closePromise = receiver.close()
      handlerDone = Promise.all([markPromise, closePromise])
    })

    await receiver.ready()
    await receiver.listen()

    await waitFor(() => handlerDone !== null, { message: 'handler to begin closing' })
    await handlerDone

    t.is(received.length, 1)
    t.is(received[0].id, n0.id)

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const replay = []
    receiver.on('notification', (n) => replay.push(n))
    await receiver.ready()
    await receiver.listen()
    await waitFor(() => replay.length === 1, { message: 'remaining notification after restart' })
    await new Promise((resolve) => setTimeout(resolve, 300))

    t.alike(replay.map((n) => n.id), [n1.id])
    t.is(await receiver.unreadCount(), 1)
    const listed = await receiver.list()
    t.alike(listed.map((n) => n.id), [n1.id, n0.id])
    t.alike(listed.map((n) => n.read), [false, true])
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
