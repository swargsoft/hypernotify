const dgram = require('node:dgram')
const DHT = require('hyperdht')

function freeUdpPort () {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => {
      const { port } = socket.address()
      socket.close(() => resolve(port))
    })
  })
}

async function createTestnet () {
  const port = await freeUdpPort()
  const bootstrapper = DHT.bootstrapper(port, '127.0.0.1')
  await bootstrapper.fullyBootstrapped()

  const bootstrap = [`127.0.0.1:${port}`]

  return {
    port,
    bootstrap,
    createNode () {
      return new DHT({ bootstrap, ephemeral: true })
    },
    async destroy () {
      await bootstrapper.destroy()
    }
  }
}

function waitFor (check, { timeout = 15000, interval = 25, message = 'condition' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    let timer = null
    let stopped = false

    const finish = (err, value) => {
      if (stopped) return
      stopped = true
      if (timer) clearTimeout(timer)
      if (err) reject(err)
      else resolve(value)
    }

    const tick = async () => {
      if (stopped) return
      try {
        const value = await check()
        if (value) return finish(null, value)
      } catch (err) {
        return finish(err)
      }
      if (Date.now() - started >= timeout) {
        return finish(new Error('Timed out waiting for ' + message))
      }
      timer = setTimeout(tick, interval)
    }

    tick()
  })
}

function waitForEvent (emitter, event, predicate = () => true, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let timer = null
    const onEvent = (value) => {
      let matches = false
      try {
        matches = predicate(value)
      } catch (err) {
        cleanup()
        return reject(err)
      }
      if (!matches) return
      cleanup()
      resolve(value)
    }
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      emitter.off(event, onEvent)
    }
    timer = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for event ' + event))
    }, timeout)
    emitter.on(event, onEvent)
  })
}

function delay (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

module.exports = {
  createTestnet,
  waitFor,
  waitForEvent,
  delay
}
