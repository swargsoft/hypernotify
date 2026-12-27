const test = require('brittle')
const Hypernotification = require('..')
const { createTestnet, waitFor } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

test('type filters: selected types are delivered, others are skipped and not markable', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver
  let fresh
  let none

  try {
    await sender.ready()
    await sender.listen()

    const a0 = await sender.send({ type: 'a', title: 'A0' })
    const c1 = await sender.send({ type: 'c', title: 'C1' })
    const b2 = await sender.send({ type: 'b', title: 'B2' })
    const a3 = await sender.send({ type: 'a', title: 'A3' })

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      types: ['a', 'b', 'a'],
      dht: net.createNode()
    })
    const received = []
    receiver.on('notification', (notification) => received.push(notification))
    await receiver.ready()
    await receiver.listen()

    await waitFor(() => received.length === 3, { message: 'three selected notifications' })
    t.alike(received.map((n) => n.id), [a0.id, b2.id, a3.id])
    t.is(await receiver.unreadCount(), 3)

    const listed = await receiver.list()
    t.alike(listed.map((n) => n.id), [a3.id, b2.id, a0.id])
    t.alike(await receiver.list({ type: 'a' }), [listed[0], listed[2]])
    t.alike(await receiver.list({ type: 'c' }), [])

    let cError = null
    try {
      await receiver.markAsRead(c1.id)
    } catch (err) {
      cError = err
    }
    t.is(cError && cError.code, 'NOTIFICATION_NOT_FOUND')

    // Same storage with a wider filter does not retroactively deliver C1.
    await receiver.close()
    receiver = null

    await sender.send({ type: 'a', title: 'A4' })
    const restarted = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const restartedEvents = []
    restarted.on('notification', (n) => restartedEvents.push(n))
    await restarted.ready()
    await restarted.listen()
    await waitFor(() => restartedEvents.length === 1, { message: 'only new matching block' })
    t.is(restartedEvents[0].title, 'A4')
    receiver = restarted

    // Fresh storage with no filter catches up every historic block, in order.
    fresh = new Hypernotification(dir + '/fresh', {
      key: sender.key,
      types: ['c'],
      dht: net.createNode()
    })
    const freshEvents = []
    fresh.on('notification', (n) => freshEvents.push(n))
    await fresh.ready()
    await fresh.listen()
    await waitFor(() => freshEvents.length === 1, { message: 'filtered historical catch-up' })
    t.is(freshEvents[0].id, c1.id)

    // An empty filter receives nothing, advances its ledger, and stats stay empty.
    none = new Hypernotification(dir + '/none', {
      key: sender.key,
      types: [],
      dht: net.createNode()
    })
    const noneEvents = []
    none.on('notification', (n) => noneEvents.push(n))
    await none.ready()
    await none.listen()
    await waitFor(() => none._deliveredByIndex.length === 5, { message: 'empty filter drains' })
    t.is(noneEvents.length, 0)
    t.is(await none.unreadCount(), 0)
    t.alike(await none.list(), [])
  } finally {
    if (none) await none.close().catch(() => {})
    if (fresh) await fresh.close().catch(() => {})
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
