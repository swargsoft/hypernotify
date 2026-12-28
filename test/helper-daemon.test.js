const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const b4a = require('b4a')
const Hypernotification = require('..')
const { startHelper } = require('../helper/daemon')
const { createTestnet, waitFor, delay } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

function silentLogger () {
  const logs = { info: [], warn: [], error: [] }
  return {
    logs,
    info: (...args) => logs.info.push(args),
    warn: (...args) => logs.warn.push(args),
    error: (...args) => logs.error.push(args)
  }
}

async function openReceiver (dir, key, node, received) {
  const receiver = new Hypernotification(dir, { key, dht: node })
  receiver.on('notification', (notification) => received.push(notification))
  await receiver.ready()
  await receiver.listen()
  return receiver
}

test('helper-daemon: receives and pops up notifications while the app is closed, using its own storage', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir('hypernotification-helper-daemon-')
  const senderDir = path.join(dir, 'sender')
  const appDir = path.join(dir, 'app')
  const helperDir = path.join(dir, 'helper')
  const sender = new Hypernotification(senderDir, { dht: net.createNode() })
  let appReceiver = null
  let helper = null

  try {
    await sender.ready()
    await sender.listen()

    const appReceived = []
    appReceiver = await openReceiver(appDir, sender.key, net.createNode(), appReceived)
    const first = await sender.send({ type: 'build.finished', title: 'First', body: 'Before close' })
    await waitFor(() => appReceived.length === 1, { message: 'app receiver first notification' })

    await appReceiver.close()
    appReceiver = null

    const popups = []
    const logger = silentLogger()
    helper = await startHelper({
      v: 1,
      key: sender.key,
      storage: helperDir,
      appStorage: appDir
    }, {
      createDht: () => net.createNode(),
      notifier: async (notification) => { popups.push(notification) },
      logger
    })

    await waitFor(() => popups.length === 1, { timeout: 30000, message: 'helper catch-up popup' })
    t.is(popups[0].id, first.id)
    t.is(popups[0].title, 'First')
    t.is(popups[0].body, 'Before close')

    const second = await sender.send({ type: 'message', title: 'While app closed', body: 'Live to helper' })
    await waitFor(() => popups.length === 2, { message: 'helper live popup' })
    t.is(popups[1].id, second.id)
    t.is(popups[1].title, 'While app closed')
    t.is(popups[1].body, 'Live to helper')
    t.is(helper.key, sender.key)
    t.is(helper.storage, helperDir)
    t.is(logger.logs.error.length, 0)

    const helperEntries = await fs.readdir(helperDir)
    t.ok(helperEntries.length > 0, 'helper opened its own storage')
    const appEntries = await fs.readdir(appDir)
    t.ok(appEntries.length > 0, 'app storage still exists and was not removed')

    const close1 = helper.close()
    const close2 = helper.close()
    t.is(close1, close2)
    await close1
    helper = null

    const popupCount = popups.length
    await sender.send({ type: 'message', title: 'After helper close', body: 'No popup' })
    await delay(400)
    t.is(popups.length, popupCount, 'no popups after helper close')
  } finally {
    if (appReceiver) await appReceiver.close().catch(() => {})
    if (helper) await helper.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('helper-daemon: restart does not replay popups and catches up missed matching types', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir('hypernotification-helper-restart-')
  const sender = new Hypernotification(path.join(dir, 'sender'), { dht: net.createNode() })
  let helper = null

  try {
    await sender.ready()
    await sender.listen()

    const config = {
      v: 1,
      key: sender.key,
      types: ['build.finished'],
      storage: path.join(dir, 'helper'),
      appStorage: path.join(dir, 'app')
    }
    const popups1 = []
    helper = await startHelper(config, {
      createDht: () => net.createNode(),
      notifier: async (notification) => { popups1.push(notification) },
      logger: silentLogger()
    })

    const first = await sender.send({ type: 'build.finished', title: 'Build one', body: 'one' })
    await sender.send({ type: 'message', title: 'Ignored', body: 'filtered' })
    await waitFor(() => popups1.length === 1, { message: 'first filtered popup' })
    t.is(popups1[0].id, first.id)
    await delay(300)
    t.is(popups1.length, 1, 'filtered type did not pop up')

    await helper.close()
    helper = null

    const missed = await sender.send({ type: 'build.finished', title: 'Build two', body: 'offline' })
    await sender.send({ type: 'build.finished', title: 'Build three', body: 'offline too' })

    const popups2 = []
    helper = await startHelper(config, {
      createDht: () => net.createNode(),
      notifier: async (notification) => { popups2.push(notification) },
      logger: silentLogger()
    })

    await waitFor(() => popups2.length === 2, { timeout: 30000, message: 'offline helper catch-up' })
    t.alike(popups2.map((n) => n.id), [missed.id, missed.id.replace(/:(\d+)$/, (_, i) => ':' + (Number(i) + 1))])
    await delay(500)
    t.is(popups2.length, 2, 'old delivered notifications were not replayed')
  } finally {
    if (helper) await helper.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('helper-daemon: popup failures and malformed blocks do not stop delivery', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir('hypernotification-helper-errors-')
  const sender = new Hypernotification(path.join(dir, 'sender'), { dht: net.createNode() })
  let helper = null

  try {
    await sender.ready()
    await sender.listen()

    const attempts = []
    const logger = silentLogger()
    helper = await startHelper({
      v: 1,
      key: sender.key,
      storage: path.join(dir, 'helper')
    }, {
      createDht: () => net.createNode(),
      notifier: async (notification) => {
        attempts.push(notification)
        if (attempts.length === 1) throw new Error('popup failed')
      },
      logger
    })

    await sender._core.append(b4a.from('{not json', 'utf8'))
    const second = await sender.send({ type: 'message', title: 'Still delivered', body: 'after bad block' })
    await waitFor(() => attempts.length === 1 && logger.logs.warn.length >= 2, {
      timeout: 30000,
      message: 'delivery after bad block and popup failure'
    })

    t.is(attempts[0].id, second.id)
    t.is(attempts[0].title, 'Still delivered')
    t.is(logger.logs.warn.length >= 2, true, 'warning and popup failure were logged')

    const third = await sender.send({ type: 'message', title: 'Third', body: 'still alive' })
    await waitFor(() => attempts.length === 2, { message: 'helper still alive after popup failure' })
    t.is(attempts[1].id, third.id)
  } finally {
    if (helper) await helper.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('helper-daemon: storage conflict rejects before opening any storage', async function (t) {
  const dir = await makeTempDir('hypernotification-helper-conflict-')
  const shared = path.join(dir, 'shared')
  try {
    let error = null
    try {
      await startHelper({
        v: 1,
        key: 'a'.repeat(64),
        storage: shared,
        appStorage: shared
      }, {
        notifier: async () => {},
        logger: silentLogger()
      })
    } catch (err) {
      error = err
    }

    t.is(error && error.code, 'HELPER_STORAGE_CONFLICT')
    let exists = true
    try {
      await fs.access(shared)
    } catch {
      exists = false
    }
    t.is(exists, false, 'conflicting storage was not opened or created')
  } finally {
    await removeDir(dir)
  }
})
