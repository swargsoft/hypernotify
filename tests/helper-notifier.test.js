const test = require('brittle')
const { EventEmitter } = require('node:events')
const { createNotifier, urgencyFor } = require('../helper/notifier')

function fakeSpawn ({ code = 0, error = null } = {}) {
  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    process.nextTick(() => {
      if (error) child.emit('error', error)
      else child.emit('close', code)
    })
    return child
  }
  return { calls, spawn }
}

async function expectCode (promise, code) {
  let error = null
  try {
    await promise
  } catch (err) {
    error = err
  }
  return error && error.code === code ? null : error || new Error('missing error for ' + code)
}

test('helper-notifier: builds safe notify-send arguments and priority urgency', async function (t) {
  const fake = fakeSpawn()
  const notifier = createNotifier({ spawn: fake.spawn })

  await notifier.notify({
    type: 'build.finished',
    title: '-Build finished',
    body: 'All checks passed.',
    priority: 'high'
  })

  t.is(fake.calls.length, 1)
  const call = fake.calls[0]
  t.is(call.command, 'notify-send')
  t.alike(call.args, [
    '--urgency=critical',
    '--',
    '-Build finished',
    'All checks passed.'
  ])
  t.ok(call.options && call.options.shell !== true, 'never invokes a shell')
  t.is(urgencyFor('low'), 'low')
  t.is(urgencyFor('normal'), 'normal')
  t.is(urgencyFor('high'), 'critical')
  t.is(urgencyFor('unknown'), 'normal')
})

test('helper-notifier: falls back to notification type when body is empty', async function (t) {
  const fake = fakeSpawn()
  const notifier = createNotifier({ spawn: fake.spawn, command: '/usr/bin/notify-send' })

  await notifier.notify({
    type: 'message',
    title: 'Hello',
    body: '',
    priority: 'low'
  })

  const call = fake.calls[0]
  t.is(call.command, '/usr/bin/notify-send')
  t.alike(call.args, [
    '--urgency=low',
    '--',
    'Hello',
    'message'
  ])
})

test('helper-notifier: reports spawn and non-zero exit failures as NOTIFY_FAILED', async function (t) {
  const failingExit = fakeSpawn({ code: 1 })
  const n1 = createNotifier({ spawn: failingExit.spawn })
  t.is(
    await expectCode(n1.notify({ type: 'note', title: 'T', body: '', priority: 'normal' }), 'NOTIFY_FAILED'),
    null
  )

  const spawnError = new Error('notify-send not found')
  const failingSpawn = fakeSpawn({ error: spawnError })
  const n2 = createNotifier({ spawn: failingSpawn.spawn })
  const error = await n2.notify({ type: 'note', title: 'T', body: '', priority: 'normal' }).then(
    () => null,
    (err) => err
  )
  t.is(error && error.code, 'NOTIFY_FAILED')
  t.is(error && error.cause, spawnError)
})

test('helper-notifier: legacy popup keeps original notify-send arguments when no identity is configured', async function (t) {
  const fake = fakeSpawn()
  const notifier = createNotifier({ spawn: fake.spawn })
  await notifier.notify({ type: 'message', title: 'Hello', body: 'Body', priority: 'normal' })
  t.alike(fake.calls[0].args, [
    '--urgency=normal',
    '--',
    'Hello',
    'Body'
  ], 'no --app-name or --icon for legacy helper')
})

test('helper-notifier: named app passes only configured app name and icon arguments', async function (t) {
  const nameOnly = fakeSpawn()
  await createNotifier({ spawn: nameOnly.spawn, appName: 'Build App' }).notify({
    type: 'message',
    title: 'T',
    body: 'B',
    priority: 'low'
  })
  t.alike(nameOnly.calls[0].args, [
    '--app-name=Build App',
    '--urgency=low',
    '--',
    'T',
    'B'
  ])

  const iconOnly = fakeSpawn()
  await createNotifier({ spawn: iconOnly.spawn, icon: '/tmp/icon.png' }).notify({
    type: 'message',
    title: 'T',
    body: 'B',
    priority: 'normal'
  })
  t.alike(iconOnly.calls[0].args, [
    '--icon=/tmp/icon.png',
    '--urgency=normal',
    '--',
    'T',
    'B'
  ])
})
