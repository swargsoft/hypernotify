const test = require('brittle')
const Hypernotification = require('..')
const { createTestnet, waitFor, delay } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

async function expectCode (promise, code) {
  let error = null
  try {
    await promise
  } catch (err) {
    error = err
  }
  return error && error.code === code ? null : error || new Error('missing error for ' + code)
}

test('shutdown: close is idempotent, safe before ready, and all methods reject CLOSED', async function (t) {
  const dir = await makeTempDir()
  const instance = new Hypernotification(dir + '/sender')

  try {
    const first = instance.close()
    const second = instance.close()
    t.is(first, second)
    await first

    t.is(await expectCode(instance.ready(), 'CLOSED'), null)
    t.is(await expectCode(instance.listen(), 'CLOSED'), null)
    t.is(await expectCode(instance.send({ type: 'note', title: 'x' }), 'CLOSED'), null)
    t.is(await expectCode(instance.markAsRead('a'.repeat(64) + ':0'), 'CLOSED'), null)
    t.is(await expectCode(instance.unreadCount(), 'CLOSED'), null)
    t.is(await expectCode(instance.list(), 'CLOSED'), null)
    t.is(instance.key, null)
  } finally {
    await removeDir(dir)
  }
})

test('shutdown: repeated ready/listen share work and do not duplicate events', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
  let receiver = null

  try {
    const senderReady = sender.ready()
    t.is(senderReady, sender.ready())
    await senderReady

    const senderListen = sender.listen()
    t.is(senderListen, sender.listen())
    await senderListen

    receiver = new Hypernotification(dir + '/receiver', {
      key: sender.key,
      dht: net.createNode()
    })
    const events = []
    receiver.on('notification', (n) => events.push(n))

    const receiverReady = receiver.ready()
    t.is(receiverReady, receiver.ready())
    await receiverReady

    const receiverListen = receiver.listen()
    t.is(receiverListen, receiver.listen())
    await receiverListen

    await sender.send({ type: 'note', title: 'Once' })
    await waitFor(() => events.length === 1, { message: 'single delivery' })
    await delay(400)
    t.is(events.length, 1)

    const close1 = receiver.close()
    const close2 = receiver.close()
    t.is(close1, close2)
    await close1
    await receiver.close()
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('shutdown: close resolves promptly during pending listen and blocked catch-up', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir()

  try {
    const sender = new Hypernotification(dir + '/sender', { dht: net.createNode() })
    await sender.ready()
    const key = sender.key
    await sender.close()

    const receiver = new Hypernotification(dir + '/receiver', {
      key,
      dht: net.createNode()
    })
    const events = []
    receiver.on('notification', (n) => events.push(n))
    await receiver.ready()
    await receiver.listen()
    await delay(100)

    const start = Date.now()
    await receiver.close()
    t.ok(Date.now() - start < 5000, 'close completes promptly')

    const pendingReceiver = new Hypernotification(dir + '/pending', {
      key,
      dht: net.createNode()
    })
    await pendingReceiver.ready()
    const listenOutcome = pendingReceiver.listen().then(
      () => ({ ok: true }),
      (err) => ({ ok: false, code: err.code })
    )
    await pendingReceiver.close()
    const outcome = await listenOutcome
    t.is(outcome.ok, false)
    t.is(outcome.code, 'CLOSED')
    t.is(events.length, 0)
  } finally {
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})
