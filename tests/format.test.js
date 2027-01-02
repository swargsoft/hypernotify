const test = require('brittle')
const b4a = require('b4a')
const fixture = require('./fixtures/v1-blocks.json')
const constants = require('../src/constants')
const {
  encodeNotification,
  decodeBlock,
  expectedId,
  validateType,
  validateIdFormat
} = require('../src/format')

const KEY = 'a'.repeat(64)
const FIXED_TIME = new Date('2026-01-02T03:04:05.678Z')

function codeOf (err) {
  return err && err.code
}

function expectCode (t, fn, code) {
  try {
    fn()
    t.fail('expected error ' + code)
  } catch (err) {
    t.is(codeOf(err), code, 'error code ' + code)
  }
}

test('format: encode full v1 block with defaults and package-generated fields', function (t) {
  const encoded = encodeNotification({
    type: 'build.finished',
    title: 'Build finished',
    body: 'All checks passed.',
    data: { branch: 'main' },
    priority: 'high'
  }, { keyHex: KEY, index: 7, now: FIXED_TIME })

  const parsed = JSON.parse(b4a.toString(encoded.block, 'utf8'))
  t.alike(Object.keys(parsed), ['v', 'id', 'time', 'type', 'title', 'body', 'data', 'priority'])
  t.is(parsed.v, 1)
  t.is(parsed.id, KEY + ':7')
  t.is(parsed.time, '2026-01-02T03:04:05.678Z')
  t.is(parsed.type, 'build.finished')
  t.is(parsed.title, 'Build finished')
  t.is(parsed.body, 'All checks passed.')
  t.alike(parsed.data, { branch: 'main' })
  t.is(parsed.priority, 'high')

  t.is(encoded.notification.id, KEY + ':7')
  t.is(encoded.notification.time, '2026-01-02T03:04:05.678Z')
  t.is(encoded.notification.type, 'build.finished')
  t.absent('v' in encoded.notification)
})

test('format: defaults for optional body, data, and priority', function (t) {
  const encoded = encodeNotification({
    type: 'note',
    title: 'Hello'
  }, { keyHex: KEY, index: 1, now: FIXED_TIME })

  const parsed = JSON.parse(b4a.toString(encoded.block, 'utf8'))
  t.is(parsed.body, '')
  t.alike(parsed.data, {})
  t.is(parsed.priority, 'normal')

  const decoded = decodeBlock(encoded.block, { keyHex: KEY, index: 1 })
  t.alike(decoded.notification, {
    id: KEY + ':1',
    time: '2026-01-02T03:04:05.678Z',
    type: 'note',
    title: 'Hello',
    body: '',
    data: {},
    priority: 'normal'
  })
})

test('format: unicode and multiline body and nested data round-trip', function (t) {
  const input = {
    type: 'chat.message',
    title: 'नमस्ते 🌍',
    body: 'line one\nline two\twith tab',
    data: { nested: { list: [1, true, null, 'ok'] }, emoji: '🚀' },
    priority: 'low'
  }
  const encoded = encodeNotification(input, { keyHex: KEY, index: 0, now: FIXED_TIME })
  const decoded = decodeBlock(encoded.block, { keyHex: KEY, index: 0 })
  t.alike(decoded.notification, encoded.notification)
  t.is(decoded.notification.title, input.title)
  t.is(decoded.notification.body, input.body)
  t.alike(decoded.notification.data, input.data)
})

test('format: decode stored full-shape v1 fixture blocks', function (t) {
  for (const sample of fixture.blocks) {
    const decoded = decodeBlock(b4a.from(sample.json, 'utf8'), {
      keyHex: fixture.keyHex,
      index: sample.index
    })
    const parsed = JSON.parse(sample.json)
    t.is(decoded.notification.id, parsed.id)
    t.is(decoded.notification.time, parsed.time)
    t.is(decoded.notification.type, parsed.type)
    t.is(decoded.notification.title, parsed.title)
    t.is(decoded.notification.body, parsed.body)
    t.alike(decoded.notification.data, parsed.data)
    t.is(decoded.notification.priority, parsed.priority)
    t.absent('v' in decoded.notification)
  }
})

test('format: generated time is valid and deterministic expected id', function (t) {
  const encoded = encodeNotification({ type: 'x', title: 'y' }, {
    keyHex: KEY,
    index: 42,
    now: FIXED_TIME
  })
  t.is(encoded.notification.id, expectedId(KEY, 42))
  t.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(encoded.notification.time))
  t.is(new Date(encoded.notification.time).toISOString(), encoded.notification.time)
})

test('format: rejects old title/body-only draft shape and bad v1 shapes', function (t) {
  const oldDraft = b4a.from(JSON.stringify({
    v: 1,
    title: 'Hello',
    body: 'Old draft'
  }))
  expectCode(t, () => decodeBlock(oldDraft, { keyHex: KEY, index: 0 }), 'INVALID_FORMAT')

  const valid = JSON.parse(
    b4a.toString(encodeNotification({ type: 'note', title: 'Hello' }, {
      keyHex: KEY,
      index: 0,
      now: FIXED_TIME
    }).block, 'utf8')
  )

  const missingType = { ...valid }
  delete missingType.type
  expectCode(
    t,
    () => decodeBlock(b4a.from(JSON.stringify(missingType)), { keyHex: KEY, index: 0 }),
    'INVALID_FORMAT'
  )

  expectCode(
    t,
    () => decodeBlock(b4a.from(JSON.stringify({ ...valid, extra: true })), { keyHex: KEY, index: 0 }),
    'INVALID_FORMAT'
  )

  expectCode(
    t,
    () => decodeBlock(b4a.from(JSON.stringify({ ...valid, v: 2 })), { keyHex: KEY, index: 0 }),
    'UNSUPPORTED_VERSION'
  )

  expectCode(
    t,
    () => decodeBlock(b4a.from('{not json'), { keyHex: KEY, index: 0 }),
    'INVALID_JSON'
  )
})

test('format: rejects invalid id, time, priority, type, title, body', function (t) {
  const valid = JSON.parse(
    b4a.toString(encodeNotification({ type: 'note', title: 'Hello' }, {
      keyHex: KEY,
      index: 0,
      now: FIXED_TIME
    }).block, 'utf8')
  )

  const cases = [
    [{ id: 'b'.repeat(64) + ':0' }, 'ID_MISMATCH'],
    [{ id: KEY + ':1' }, 'ID_MISMATCH'],
    [{ id: KEY + ':01' }, 'ID_MISMATCH'],
    [{ time: '2026-02-30T03:04:05.678Z' }, 'INVALID_TIME'],
    [{ time: 'not-a-time' }, 'INVALID_TIME'],
    [{ priority: 'urgent' }, 'INVALID_PRIORITY'],
    [{ type: '' }, 'INVALID_TYPE'],
    [{ type: ' padded ' }, 'INVALID_TYPE'],
    [{ type: 'bad\nline' }, 'INVALID_TYPE'],
    [{ title: '' }, 'INVALID_TITLE'],
    [{ title: 'bad\nline' }, 'INVALID_TITLE'],
    [{ body: 123 }, 'INVALID_BODY']
  ]

  for (const [patch, code] of cases) {
    expectCode(
      t,
      () => decodeBlock(b4a.from(JSON.stringify({ ...valid, ...patch })), { keyHex: KEY, index: 0 }),
      code
    )
  }
})

test('format: rejects malformed send input and caller-supplied id/time', function (t) {
  const badInputs = [
    null,
    [],
    'note',
    {},
    { title: 'Hello' },
    { type: 'note' },
    { type: 'note', title: 'Hello', id: 'x' },
    { type: 'note', title: 'Hello', time: '2026-01-02T03:04:05.678Z' },
    { type: 'note', title: 'Hello', v: 1 },
    { type: 'note', title: 'Hello', unknown: true },
    { type: '', title: 'Hello' },
    { type: 'note', title: '' },
    { type: 'note', title: 'Hello', priority: 'urgent' },
    { type: 'note', title: 'Hello', body: 1 }
  ]

  for (const input of badInputs) {
    expectCode(
      t,
      () => encodeNotification(input, { keyHex: KEY, index: 0, now: FIXED_TIME }),
      'INVALID_NOTIFICATION'
    )
  }
})

test('format: byte limits for type, title, body, data and whole block', function (t) {
  const now = FIXED_TIME
  const keyHex = KEY

  t.ok(validateType('a'))
  t.ok(validateType('a'.repeat(64)))
  t.absent(validateType('a'.repeat(65)))
  t.absent(validateType('é'.repeat(33))) // 66 UTF-8 bytes
  t.absent(validateType('   '))
  t.absent(validateType('x '))
  t.absent(validateType(' x'))

  t.ok(encodeNotification({ type: 'a', title: 't'.repeat(256) }, { keyHex, index: 0, now }))
  expectCode(
    t,
    () => encodeNotification({ type: 'a', title: 't'.repeat(257) }, { keyHex, index: 0, now }),
    'INVALID_NOTIFICATION'
  )
  expectCode(
    t,
    () => encodeNotification({ type: 'a', title: 'é'.repeat(129) }, { keyHex, index: 0, now }),
    'INVALID_NOTIFICATION'
  )

  t.ok(encodeNotification({ type: 'a', title: 't', body: '' }, { keyHex, index: 0, now }))
  t.ok(encodeNotification({ type: 'a', title: 't', body: 'b'.repeat(4096) }, { keyHex, index: 0, now }))
  expectCode(
    t,
    () => encodeNotification({ type: 'a', title: 't', body: 'b'.repeat(4097) }, { keyHex, index: 0, now }),
    'INVALID_NOTIFICATION'
  )
  expectCode(
    t,
    () => encodeNotification({ type: 'a', title: 't', body: 'é'.repeat(2049) }, { keyHex, index: 0, now }),
    'INVALID_NOTIFICATION'
  )

  // 2048 bytes of compact JSON data accepted, 2049 rejected.
  const data2048 = { d: 'x'.repeat(2048 - '{"d":""}'.length) }
  const data2049 = { d: 'x'.repeat(2049 - '{"d":""}'.length) }
  const encoded = encodeNotification({ type: 'a', title: 't', data: data2048 }, { keyHex, index: 0, now })
  t.ok(encoded.block.byteLength <= constants.MAX_BLOCK_BYTES)
  expectCode(
    t,
    () => encodeNotification({ type: 'a', title: 't', data: data2049 }, { keyHex, index: 0, now }),
    'INVALID_NOTIFICATION'
  )

  // Hard encoded-block limit (escaping makes a within-field body too large in total).
  const escaping = '\u0001'.repeat(3000) // 3000 bytes raw, 18000 bytes JSON-escaped
  expectCode(
    t,
    () => encodeNotification({ type: 'a', title: 't', body: escaping }, { keyHex, index: 0, now }),
    'INVALID_NOTIFICATION'
  )
})

test('format: data must be a small plain JSON object within depth 8', function (t) {
  const now = FIXED_TIME
  const base = { type: 'a', title: 't' }

  const badData = [
    null,
    [],
    'string',
    1,
    true,
    { fn: () => {} },
    { undef: undefined },
    { sym: Symbol('x') },
    { big: 1n },
    { num: NaN },
    { inf: Infinity },
    { '__proto__': { polluted: true } },
    { nested: { constructor: 'x' } },
    { nested: { prototype: 'x' } },
    new Date(),
    new Map()
  ]

  for (const data of badData) {
    expectCode(
      t,
      () => encodeNotification({ ...base, data }, { keyHex: KEY, index: 0, now }),
      'INVALID_NOTIFICATION'
    )
  }

  const cyclic = { a: {} }
  cyclic.a.self = cyclic
  expectCode(
    t,
    () => encodeNotification({ ...base, data: cyclic }, { keyHex: KEY, index: 0, now }),
    'INVALID_NOTIFICATION'
  )

  const sparse = []
  sparse[1] = 'x'
  expectCode(
    t,
    () => encodeNotification({ ...base, data: { sparse } }, { keyHex: KEY, index: 0, now }),
    'INVALID_NOTIFICATION'
  )

  // Depth 1 is the top-level object; depth 8 is allowed, depth 9 is rejected.
  let okData = { leaf: true }
  for (let i = 1; i < 8; i++) okData = { next: okData }
  t.ok(encodeNotification({ ...base, data: okData }, { keyHex: KEY, index: 0, now }))

  let tooDeep = { leaf: true }
  for (let i = 1; i < 9; i++) tooDeep = { next: tooDeep }
  expectCode(
    t,
    () => encodeNotification({ ...base, data: tooDeep }, { keyHex: KEY, index: 0, now }),
    'INVALID_NOTIFICATION'
  )
})

test('format: id validation helper', function (t) {
  t.ok(validateIdFormat(KEY + ':0', KEY))
  t.ok(validateIdFormat(KEY + ':1234567890123456', KEY))
  t.absent(validateIdFormat(KEY + ':01', KEY))
  t.absent(validateIdFormat(KEY + ':-1', KEY))
  t.absent(validateIdFormat('b'.repeat(64) + ':0', KEY))
  t.absent(validateIdFormat('not-an-id', KEY))
  t.absent(validateIdFormat(123, KEY))
  t.absent(validateIdFormat(KEY + ':9007199254740992', KEY))
})
