const test = require('brittle')
const b4a = require('b4a')
const Hypernotification = require('..')
const { makeTempDir, removeDir } = require('./helpers/temp')

const VALID_KEY = 'a'.repeat(64)

async function expectRejectCode (t, promise, code, label = code) {
  let error = null
  try {
    await promise
  } catch (err) {
    error = err
  }
  t.is(error && error.code, code, label)
}

test('validation: invalid storage, key, and types reject on ready', async function (t) {
  const dir = await makeTempDir()

  try {
    for (const storage of ['', '   ', 123, null, [], true]) {
      const instance = new Hypernotification(storage)
      await expectRejectCode(t, instance.ready(), 'INVALID_STORAGE', 'storage ' + JSON.stringify(storage))
      await instance.close()
    }

    for (const key of ['abc', 'g'.repeat(64), b4a.alloc(31), null, 42, {}]) {
      const instance = new Hypernotification(dir + '/bad-key', { key })
      await expectRejectCode(t, instance.ready(), 'INVALID_KEY')
      await instance.close()
    }

    const badTypeArrays = [
      'note',
      {},
      123,
      [1],
      [''],
      [' x'],
      ['bad\nline'],
      new Array(129).fill('a')
    ]
    for (const types of badTypeArrays) {
      const instance = new Hypernotification(dir + '/bad-types-' + Math.random(), {
        key: VALID_KEY,
        types
      })
      await expectRejectCode(t, instance.ready(), 'INVALID_TYPES')
      await instance.close()
    }

    const senderWithTypes = new Hypernotification(dir + '/sender-types', {
      types: ['note']
    })
    await expectRejectCode(t, senderWithTypes.ready(), 'INVALID_TYPES')
    await senderWithTypes.close()
  } finally {
    await removeDir(dir)
  }
})

test('validation: send misuse rejects INVALID_NOTIFICATION and appends nothing', async function (t) {
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender')

  try {
    await expectRejectCode(
      t,
      sender.send({ type: 'note', title: 'Not ready' }),
      'NOT_READY'
    )
    await expectRejectCode(t, sender.listen(), 'NOT_READY')

    await sender.ready()

    const badInputs = [
      null,
      [],
      'note',
      {},
      { title: 'Missing type' },
      { type: 'note' },
      { type: '', title: 'Empty type' },
      { type: 'note', title: '' },
      { type: 'note', title: 'Extra', id: VALID_KEY + ':0' },
      { type: 'note', title: 'Extra', time: '2026-01-02T03:04:05.678Z' },
      { type: 'note', title: 'Extra', v: 1 },
      { type: 'note', title: 'Extra', unknown: true },
      { type: 'note', title: 'Bad priority', priority: 'urgent' },
      { type: 'note', title: 'Bad body', body: 1 },
      { type: 'note', title: 'Bad data', data: [] },
      { type: 'note', title: 'Bad data', data: { fn: () => {} } },
      { type: 'note', title: 'Too long', title: 'x'.repeat(257) }
    ]

    for (const input of badInputs) {
      await expectRejectCode(t, sender.send(input), 'INVALID_NOTIFICATION')
    }

    t.is(sender._core.length, 0)

    // Sender read APIs reject with NOT_RECEIVER.
    await expectRejectCode(t, sender.markAsRead(sender.key + ':0'), 'NOT_RECEIVER')
    await expectRejectCode(t, sender.unreadCount(), 'NOT_RECEIVER')
    await expectRejectCode(t, sender.list(), 'NOT_RECEIVER')
  } finally {
    await sender.close()
    await removeDir(dir)
  }
})

test('validation: receiver role, IDs, not-ready, and list options errors', async function (t) {
  const dir = await makeTempDir()
  const receiver = new Hypernotification(dir + '/receiver', { key: VALID_KEY })

  try {
    await expectRejectCode(t, receiver.markAsRead(VALID_KEY + ':0'), 'NOT_READY')
    await expectRejectCode(t, receiver.unreadCount(), 'NOT_READY')
    await expectRejectCode(t, receiver.list(), 'NOT_READY')

    await receiver.ready()

    await expectRejectCode(
      t,
      receiver.send({ type: 'note', title: 'Nope' }),
      'NOT_WRITABLE'
    )

    for (const id of ['bad', VALID_KEY + ':01', 'b'.repeat(64) + ':0', 123, VALID_KEY + ':9007199254740992']) {
      await expectRejectCode(t, receiver.markAsRead(id), 'INVALID_ID')
    }

    await expectRejectCode(
      t,
      receiver.markAsRead(VALID_KEY + ':0'),
      'NOTIFICATION_NOT_FOUND'
    )
    await expectRejectCode(
      t,
      receiver.markAsRead(VALID_KEY + ':99'),
      'NOTIFICATION_NOT_FOUND'
    )

    for (const options of [
      null,
      'bad',
      [],
      { limit: 0 },
      { limit: 501 },
      { limit: 1.5 },
      { limit: '10' },
      { type: '' },
      { type: ' bad' },
      { unknown: true }
    ]) {
      await expectRejectCode(t, receiver.list(options), 'INVALID_LIST_OPTIONS')
    }

    t.is(await receiver.unreadCount(), 0)
    t.alike(await receiver.list(), [])
  } finally {
    await receiver.close()
    await removeDir(dir)
  }
})

test('validation: concurrent send is serialized in call order', async function (t) {
  const dir = await makeTempDir()
  const sender = new Hypernotification(dir + '/sender')

  try {
    await sender.ready()
    const sends = []
    for (let i = 0; i < 8; i++) {
      sends.push(sender.send({ type: 'note', title: 'Message ' + i }))
    }
    const results = await Promise.all(sends)
    for (let i = 0; i < results.length; i++) {
      t.is(results[i].id, sender.key + ':' + i)
      t.is(results[i].title, 'Message ' + i)
    }
    t.is(sender._core.length, 8)

    await expectRejectCode(
      t,
      sender.send({ type: 'note', title: 'bad', extra: true }),
      'INVALID_NOTIFICATION'
    )
    const after = await sender.send({ type: 'note', title: 'After failure' })
    t.is(after.id, sender.key + ':8')
  } finally {
    await sender.close()
    await removeDir(dir)
  }
})
