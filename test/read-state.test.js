const test = require('brittle')
const b4a = require('b4a')
const Corestore = require('corestore')
const Hypernotification = require('..')
const constants = require('../src/constants')
const { createTestnet, waitFor, delay } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

async function expectRejectCode (promise, code) {
  let error = null
  try {
    await promise
  } catch (err) {
    error = err
  }
  return error && error.code === code ? null : error || new Error('missing error')
}

async function truncateCore (dir, name) {
  const store = new Corestore(dir)
  await store.ready()
  const core = store.get({ name })
  await core.ready()
  await core.truncate(0)
  await core.close()
  await store.close()
}

test('read-state: delivered is unread, list paging/filter/fresh copies, markAsRead, independence', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver = null
  let other = null

  try {
    await sender.ready()
    await sender.listen()

    const sent = []
    for (let i = 0; i < 55; i++) {
      sent.push(await sender.send({
        type: i % 2 === 0 ? 'alpha' : 'beta',
        title: 'Notification ' + i,
        body: 'Body ' + i,
        data: { index: i, nested: { even: i % 2 === 0 } },
        priority: i % 3 === 0 ? 'high' : 'normal'
      }))
    }

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const events = []
    receiver.on('notification', (n) => events.push(n))
    await receiver.ready()
    await receiver.listen()
    await waitFor(() => events.length === 55, {
      timeout: 30000,
      message: '55 delivered notifications'
    })

    t.is(await receiver.unreadCount(), 55)

    const defaultList = await receiver.list()
    t.is(defaultList.length, 50)
    t.is(defaultList[0].id, sent[54].id)
    t.is(defaultList[49].id, sent[5].id)
    t.ok(defaultList.every((item) => item.read === false))

    const topFive = await receiver.list({ limit: 5 })
    t.alike(topFive.map((item) => item.id), [54, 53, 52, 51, 50].map((i) => sent[i].id))

    const alphaTen = await receiver.list({ type: 'alpha', limit: 10 })
    t.alike(
      alphaTen.map((item) => item.id),
      [54, 52, 50, 48, 46, 44, 42, 40, 38, 36].map((i) => sent[i].id)
    )
    t.ok(alphaTen.every((item) => item.type === 'alpha'))

    const copy1 = await receiver.list({ limit: 1 })
    copy1[0].data.index = 999
    copy1[0].data.nested.even = false
    const copy2 = await receiver.list({ limit: 1 })
    t.is(copy2[0].data.index, 54)
    t.is(copy2[0].data.nested.even, true)

    await receiver.markAsRead(sent[0].id)
    t.is(await receiver.unreadCount(), 54)
    t.is(receiver._readCore.length, 1)
    await receiver.markAsRead(sent[0].id)
    t.is(await receiver.unreadCount(), 54)
    t.is(receiver._readCore.length, 1)

    const afterMark = await receiver.list({ limit: 100 })
    t.is(afterMark.length, 55)
    const byId = new Map(afterMark.map((item) => [item.id, item]))
    t.is(byId.get(sent[0].id).read, true)
    t.is(byId.get(sent[1].id).read, false)

    await receiver.markAsRead(sent[1].id)
    t.is(await receiver.unreadCount(), 53)

    // Events were not emitted by marking, and delivery cursor did not move.
    await delay(100)
    t.is(events.length, 55)

    // Independent receiver keeps its own unread state for the same notification IDs.
    other = new Hypernotification(dir + '/other', {
      key: sender.key,
      dht: net.createNode()
    })
    const otherEvents = []
    other.on('notification', (n) => otherEvents.push(n))
    await other.ready()
    await other.listen()
    await waitFor(() => otherEvents.length === 55, {
      timeout: 30000,
      message: 'second receiver catch-up'
    })
    t.is(await other.unreadCount(), 55)
    await other.markAsRead(sent[0].id)
    t.is(await other.unreadCount(), 54)
    t.is(await receiver.unreadCount(), 53)

    // Persisted read state survives a clean restart, with no redelivery.
    await receiver.close()
    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const restartEvents = []
    receiver.on('notification', (n) => restartEvents.push(n))
    await receiver.ready()
    await receiver.listen()
    await delay(400)
    t.is(restartEvents.length, 0)
    t.is(await receiver.unreadCount(), 53)
    const persisted = await receiver.list({ limit: 100 })
    t.is(persisted.length, 55)
    const persistedById = new Map(persisted.map((item) => [item.id, item]))
    t.is(persistedById.get(sent[0].id).read, true)
    t.is(persistedById.get(sent[1].id).read, true)
    t.is(persistedById.get(sent[2].id).read, false)

    // Clearing local read state does not re-deliver already processed blocks.
    await receiver.close()
    await truncateCore(dir + '/receiver', constants.READ_CORE_PREFIX + sender.key)
    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const afterClearEvents = []
    receiver.on('notification', (n) => afterClearEvents.push(n))
    await receiver.ready()
    await receiver.listen()
    await delay(400)
    t.is(afterClearEvents.length, 0)
    t.is(await receiver.unreadCount(), 55)
    const clearedList = await receiver.list({ limit: 100 })
    t.is(clearedList.length, 55)
    t.ok(clearedList.every((item) => item.read === false))
  } finally {
    if (other) await other.close().catch(() => {})
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('read-state: markAsRead works inside the notification event handler', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver = null

  try {
    await sender.ready()
    await sender.listen()
    const sent = await sender.send({ type: 'note', title: 'Mark me' })

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    let markPromise = null
    receiver.on('notification', (notification) => {
      markPromise = receiver.markAsRead(notification.id)
    })

    await receiver.ready()
    await receiver.listen()
    await waitFor(() => markPromise !== null, { message: 'notification event' })
    await markPromise

    t.is(await receiver.unreadCount(), 0)
    const listed = await receiver.list()
    t.is(listed.length, 1)
    t.is(listed[0].id, sent.id)
    t.is(listed[0].read, true)
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('read-state: corrupted delivery ledger and read state fail closed', async function (t) {
  const dir = await makeTempDir()
  const key = 'a'.repeat(64)

  try {
    const deliveryStorage = dir + '/delivery-corrupt'
    let receiver = new Hypernotification(deliveryStorage, { key })
    await receiver.ready()
    await receiver.close()

    {
      const store = new Corestore(deliveryStorage)
      await store.ready()
      const core = store.get({ name: constants.DELIVERY_CORE_PREFIX + key })
      await core.ready()
      await core.append(b4a.from('{not valid json', 'utf8'))
      await core.close()
      await store.close()
    }

    receiver = new Hypernotification(deliveryStorage, { key })
    t.is(await expectRejectCode(receiver.ready(), 'INVALID_CURSOR'), null)
    await receiver.close()

    const readStorage = dir + '/read-corrupt'
    receiver = new Hypernotification(readStorage, { key })
    await receiver.ready()
    await receiver.close()

    {
      const store = new Corestore(readStorage)
      await store.ready()
      const core = store.get({ name: constants.READ_CORE_PREFIX + key })
      await core.ready()
      await core.append(b4a.from('{not valid json', 'utf8'))
      await core.close()
      await store.close()
    }

    receiver = new Hypernotification(readStorage, { key })
    t.is(await expectRejectCode(receiver.ready(), 'INVALID_READ_STATE'), null)
    await receiver.close()
  } finally {
    await removeDir(dir)
  }
})
