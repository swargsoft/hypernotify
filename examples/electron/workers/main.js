// CommonJS Bare worker for a hello-pear-electron-shaped app.
// Copy this file over/into the template's workers/main.js and add
// `hypernotification` to the app's dependencies.

const PearRuntime = require('pear-runtime') // pear-runtime on desktop; pear-mobile on mobile
const Hyperswarm = require('hyperswarm')
const Corestore = require('corestore')
const goodbye = require('graceful-goodbye')
const FramedStream = require('framed-stream')
const path = require('bare-path')
const dir = require('bare-storage')
const { isBareKit } = require('which-runtime')
const Hypernotification = require('hypernotification')

// mobile doesn't have the executable path (argv[0])
// and the worker entry path (argv[1]) in the workers argv's
const argv = (index) => Bare.argv[index + (isBareKit ? 0 : 2)]

const updaterConfig = {
  updates: argv(0) !== 'false',
  version: argv(1),
  upgrade: argv(2),
  name: argv(3),
  dir: argv(4) || dir.persistent(),
  app: argv(5)
}

const pipe = new FramedStream(Bare.IPC)
const store = new Corestore(path.join(updaterConfig.dir, 'pear-runtime', 'corestore'))
const swarm = new Hyperswarm()
const pear = new PearRuntime({ ...updaterConfig, swarm, store })

let notificationInstance = null

function send (message) {
  pipe.write(JSON.stringify(message))
}

function sendError (err) {
  send({
    type: 'error',
    code: (err && err.code) || 'ERROR',
    message: (err && err.message) || String(err)
  })
}

async function initInstance (message) {
  if (notificationInstance) {
    await notificationInstance.close().catch(() => {})
    notificationInstance = null
  }

  const isReceiver = message.key !== undefined && message.key !== null && message.key !== ''
  const storageName = isReceiver
    ? 'receiver-' + String(message.key).slice(0, 16)
    : 'sender'

  const options = {}
  if (isReceiver) options.key = message.key
  if (isReceiver && Object.prototype.hasOwnProperty.call(message, 'types')) {
    options.types = message.types
  }

  const instance = new Hypernotification(
    path.join(updaterConfig.dir, 'hypernotification', storageName),
    options
  )

  instance.on('notification', (notification) => {
    send({ type: 'notification', notification })
  })
  instance.on('warning', (warning) => {
    send({ type: 'warning', warning })
  })

  notificationInstance = instance

  await instance.ready()
  await instance.listen()

  send({
    type: 'ready',
    role: isReceiver ? 'receiver' : 'sender',
    key: instance.key
  })
}

async function refreshReceiver () {
  if (!notificationInstance) throw new Error('Call init first')
  const items = await notificationInstance.list({ limit: 100 })
  const unread = await notificationInstance.unreadCount()
  send({ type: 'notifications', items, unread })
}

async function handleMessage (raw) {
  if (raw === 'pear:applyUpdate') {
    await pear.ready()
    await pear.updater.applyUpdate()
    pipe.write('pear:updateApplied')
    return
  }

  let message
  try {
    message = JSON.parse(raw)
  } catch {
    pipe.write(raw)
    return
  }

  if (!message || typeof message !== 'object') {
    throw new Error('Invalid worker message')
  }

  switch (message.type) {
    case 'init':
      await initInstance(message)
      return

    case 'send': {
      if (!notificationInstance) throw new Error('Call init first')
      const sent = await notificationInstance.send(message.notification)
      send({ type: 'sent', notification: sent })
      return
    }

    case 'list':
      await refreshReceiver()
      return

    case 'unreadCount': {
      if (!notificationInstance) throw new Error('Call init first')
      const count = await notificationInstance.unreadCount()
      send({ type: 'unread', count })
      return
    }

    case 'markRead': {
      if (!notificationInstance) throw new Error('Call init first')
      await notificationInstance.markAsRead(message.id)
      send({ type: 'marked', id: message.id })
      await refreshReceiver()
      return
    }

    default:
      throw new Error('Unknown worker message type: ' + message.type)
  }
}

let queue = Promise.resolve()
pipe.on('data', (data) => {
  const raw = data.toString()
  queue = queue.then(() => handleMessage(raw)).catch((err) => {
    sendError(err)
  })
})

pear.updater.on('update-scheduled', (delay) => pipe.write('update-scheduled ' + delay))
pear.updater.on('updating', () => pipe.write('updating'))
pear.updater.on('updated', () => pipe.write('updated'))
pear.on('minver-required', () => pipe.write('minver-required'))

goodbye(async () => {
  if (notificationInstance) await notificationInstance.close().catch(() => {})
  await swarm.destroy()
  await pear.close()
  await store.close()
})

pipe.write('Hello from worker')
