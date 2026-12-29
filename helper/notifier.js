'use strict'

const { spawn } = require('node:child_process')
const { createError } = require('../src/errors')

const APP_NAME = 'Hypernotification'
const DEFAULT_COMMAND = 'notify-send'
const URGENCIES = Object.freeze({
  low: 'low',
  normal: 'normal',
  high: 'critical'
})

function urgencyFor (priority) {
  return URGENCIES[priority] || URGENCIES.normal
}

function buildArgs (notification, identity = {}) {
  const title = notification && typeof notification.title === 'string'
    ? notification.title
    : 'Hypernotification'
  const fallbackBody = notification && typeof notification.type === 'string'
    ? notification.type
    : ''
  const body = notification && typeof notification.body === 'string' && notification.body.length > 0
    ? notification.body
    : fallbackBody
  const appName = identity && typeof identity.appName === 'string' && identity.appName.length > 0
    ? identity.appName
    : APP_NAME
  const args = ['--app-name=' + appName]
  if (identity && typeof identity.icon === 'string' && identity.icon.length > 0) {
    args.push('--icon=' + identity.icon)
  }
  args.push(
    '--urgency=' + urgencyFor(notification && notification.priority),
    '--',
    title,
    body
  )
  return args
}

function createNotifier (options = {}) {
  const command = typeof options.command === 'string' && options.command.length > 0
    ? options.command
    : DEFAULT_COMMAND
  const spawnImpl = typeof options.spawn === 'function' ? options.spawn : spawn
  const identity = {}
  if (typeof options.appName === 'string' && options.appName.length > 0) {
    identity.appName = options.appName
  }
  if (typeof options.icon === 'string' && options.icon.length > 0) {
    identity.icon = options.icon
  }

  async function notify (notification) {
    const args = buildArgs(notification, identity)
    await new Promise((resolve, reject) => {
      let settled = false
      const finish = (err) => {
        if (settled) return
        settled = true
        if (err) reject(err)
        else resolve()
      }

      let child
      try {
        child = spawnImpl(command, args, { stdio: 'ignore', shell: false })
      } catch (err) {
        finish(createError('NOTIFY_FAILED', 'could not start popup notifier', err))
        return
      }

      if (!child || typeof child.once !== 'function') {
        finish(createError('NOTIFY_FAILED', 'popup notifier did not return a process'))
        return
      }

      child.once('error', (err) => {
        finish(createError('NOTIFY_FAILED', 'popup notifier failed to start', err))
      })
      child.once('close', (code, signal) => {
        if (code === 0) {
          finish(null)
          return
        }
        finish(createError(
          'NOTIFY_FAILED',
          'popup notifier exited with ' + (signal ? 'signal ' + signal : 'code ' + code)
        ))
      })
    })
  }

  return { notify }
}

module.exports = {
  APP_NAME,
  DEFAULT_COMMAND,
  urgencyFor,
  buildArgs,
  createNotifier
}
