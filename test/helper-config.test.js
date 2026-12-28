const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const {
  validateHelperConfig,
  loadHelperConfig,
  assertDistinctStorage
} = require('../helper/config')
const { makeTempDir, removeDir } = require('./helpers/temp')

const KEY = 'a'.repeat(64)
const POSIX = { platform: 'linux', pathApi: path.posix }

async function expectCode (promise, code) {
  let error = null
  try {
    await promise
  } catch (err) {
    error = err
  }
  return error && error.code === code ? null : error || new Error('missing error for ' + code)
}

function expectThrowCode (fn, code) {
  try {
    fn()
    return new Error('expected throw ' + code)
  } catch (err) {
    return err && err.code === code ? null : err
  }
}

test('helper-config: validates v1 config, normalizes key/types, preserves absolute paths', function (t) {
  const normalized = validateHelperConfig({
    v: 1,
    key: KEY.toUpperCase(),
    types: ['build.finished', 'message', 'build.finished'],
    storage: '/tmp/helper-receiver',
    appStorage: '/tmp/app-receiver'
  }, POSIX)

  t.alike(normalized, {
    v: 1,
    key: KEY,
    types: ['build.finished', 'message'],
    storage: '/tmp/helper-receiver',
    appStorage: '/tmp/app-receiver'
  })

  const minimal = validateHelperConfig({
    v: 1,
    key: KEY,
    storage: '/tmp/helper-only'
  }, POSIX)
  t.alike(minimal, {
    v: 1,
    key: KEY,
    storage: '/tmp/helper-only'
  })
  t.is(Object.prototype.hasOwnProperty.call(minimal, 'types'), false)
  t.is(Object.prototype.hasOwnProperty.call(minimal, 'appStorage'), false)
})

test('helper-config: rejects bad shapes, keys, types, paths and unknown fields', async function (t) {
  const bad = [
    null,
    [],
    'config',
    {},
    { v: 2, key: KEY, storage: '/tmp/h' },
    { v: 1, key: 'short', storage: '/tmp/h' },
    { v: 1, key: KEY, storage: '' },
    { v: 1, key: KEY, storage: 'relative/helper' },
    { v: 1, key: KEY, storage: '/tmp/h', extra: true },
    { v: 1, key: KEY, storage: '/tmp/h', types: 'note' },
    { v: 1, key: KEY, storage: '/tmp/h', types: [' bad'] },
    { v: 1, key: KEY, storage: '/tmp/h', types: [''] },
    { v: 1, key: KEY, storage: '/tmp/h', types: Array.from({ length: 129 }, (_, i) => 'type' + i) },
    { v: 1, key: KEY, storage: '/tmp/h', appStorage: 'relative/app' }
  ]

  for (const config of bad) {
    t.is(expectThrowCode(() => validateHelperConfig(config, POSIX), 'INVALID_HELPER_CONFIG'), null)
  }

  const valid = { v: 1, key: KEY, storage: '/tmp/h' }
  t.is(validateHelperConfig({ ...valid, types: [] }, POSIX).types.length, 0)
  t.is(validateHelperConfig({ ...valid, types: Array.from({ length: 128 }, (_, i) => 'type' + i) }, POSIX).types.length, 128)
})

test('helper-config: rejects equal or nested helper/app storage paths in both directions', function (t) {
  const conflicts = [
    ['/tmp/hypernotification/shared', '/tmp/hypernotification/shared'],
    ['/tmp/hypernotification/helper', '/tmp/hypernotification/helper'],
    ['/tmp/hypernotification/helper', '/tmp/hypernotification/helper/nested'],
    ['/tmp/hypernotification/helper/nested', '/tmp/hypernotification/helper'],
    ['/tmp/hypernotification/helper/../shared', '/tmp/hypernotification/shared'],
    ['/tmp/hypernotification/helper/', '/tmp/hypernotification/helper']
  ]

  for (const [storage, appStorage] of conflicts) {
    t.is(
      expectThrowCode(() => validateHelperConfig({ v: 1, key: KEY, storage, appStorage }, POSIX), 'HELPER_STORAGE_CONFLICT'),
      null,
      storage + ' vs ' + appStorage
    )
  }

  t.is(expectThrowCode(() => assertDistinctStorage('/tmp/a', '/tmp/a/b', POSIX), 'HELPER_STORAGE_CONFLICT'), null)
  t.is(expectThrowCode(() => assertDistinctStorage('/tmp/a/b', '/tmp/a', POSIX), 'HELPER_STORAGE_CONFLICT'), null)
})

test('helper-config: accepts distinct storage paths and resolves normalized paths', function (t) {
  const normalized = validateHelperConfig({
    v: 1,
    key: KEY,
    storage: '/tmp/hypernotification/helper/../helper',
    appStorage: '/tmp/hypernotification/app/../app'
  }, POSIX)

  t.is(normalized.storage, '/tmp/hypernotification/helper')
  t.is(normalized.appStorage, '/tmp/hypernotification/app')

  const distinct = assertDistinctStorage('/tmp/hypernotification/helper', '/tmp/hypernotification/app', POSIX)
  t.alike(distinct, {
    storage: '/tmp/hypernotification/helper',
    appStorage: '/tmp/hypernotification/app'
  })

  t.is(assertDistinctStorage('/tmp/hypernotification/helper', undefined, POSIX).appStorage, undefined)
  t.is(assertDistinctStorage('/tmp/hypernotification/helper', '/tmp/hypernotification/helper2', POSIX).storage, '/tmp/hypernotification/helper')
  t.is(
    assertDistinctStorage('/tmp/hypernotification/same-prefix-helper', '/tmp/hypernotification/same-prefix', POSIX).storage,
    '/tmp/hypernotification/same-prefix-helper'
  )
})

test('helper-config: loadHelperConfig reads a file and reports missing or bad JSON safely', async function (t) {
  const dir = await makeTempDir('hypernotification-helper-config-')
  try {
    const file = path.join(dir, 'config.json')
    await fs.writeFile(file, JSON.stringify({ v: 1, key: KEY, storage: path.join(dir, 'helper') }))
    const loaded = await loadHelperConfig(file)
    t.is(loaded.key, KEY)
    t.is(loaded.storage, path.join(dir, 'helper'))

    await fs.writeFile(file, '{bad json')
    t.is(await expectCode(loadHelperConfig(file), 'INVALID_HELPER_CONFIG'), null)

    t.is(await expectCode(loadHelperConfig(path.join(dir, 'missing.json')), 'HELPER_CONFIG_NOT_FOUND'), null)
  } finally {
    await removeDir(dir)
  }
})
