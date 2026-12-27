const b4a = require('b4a')
const constants = require('./constants')
const { createError } = require('./errors')

const CONTROL_RE = /[\u0000-\u001F\u007F]/
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const ID_RE = /^([0-9a-f]{64}):(0|[1-9][0-9]*)$/
const PUBLIC_FIELDS = ['id', 'time', 'type', 'title', 'body', 'data', 'priority']
const STORED_FIELDS = ['v', 'id', 'time', 'type', 'title', 'body', 'data', 'priority']
const SEND_FIELDS = new Set(['type', 'title', 'body', 'data', 'priority'])
const DANGEROUS_DATA_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_SAFE = Number.MAX_SAFE_INTEGER

function isPlainObject (value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function byteLength (string) {
  return b4a.byteLength(string, 'utf8')
}

function hasOwn (object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function isValidKeyHex (keyHex) {
  return typeof keyHex === 'string' && /^[0-9a-f]{64}$/.test(keyHex)
}

function expectedId (keyHex, index) {
  if (!isValidKeyHex(keyHex)) {
    throw createError('INVALID_KEY', 'keyHex must be 64 lowercase hex characters')
  }
  if (!Number.isSafeInteger(index) || index < 0) {
    throw createError('INVALID_ID', 'index must be a non-negative safe integer')
  }
  return keyHex + ':' + index
}

function validateType (type) {
  if (typeof type !== 'string') return false
  const bytes = byteLength(type)
  if (bytes < 1 || bytes > constants.MAX_TYPE_BYTES) return false
  if (CONTROL_RE.test(type)) return false
  if (type.trim() !== type) return false
  return true
}

function validateIdFormat (id, keyHex) {
  if (typeof id !== 'string') return false
  if (!isValidKeyHex(keyHex)) return false
  const match = ID_RE.exec(id)
  if (!match) return false
  if (match[1] !== keyHex) return false
  if (match[2].length > String(MAX_SAFE).length) return false
  const index = Number(match[2])
  return Number.isSafeInteger(index) && index >= 0
}

function parseId (id, keyHex) {
  if (!validateIdFormat(id, keyHex)) return null
  const separator = id.lastIndexOf(':')
  return Number(id.slice(separator + 1))
}

function assertType (type) {
  if (!validateType(type)) {
    throw createError('INVALID_TYPE', 'type must be 1-64 UTF-8 bytes, trimmed, with no control characters')
  }
}

function assertTitle (title) {
  if (typeof title !== 'string') {
    throw createError('INVALID_TITLE', 'title must be a string')
  }
  const bytes = byteLength(title)
  if (bytes < 1 || bytes > constants.MAX_TITLE_BYTES) {
    throw createError('INVALID_TITLE', 'title must be 1-256 UTF-8 bytes')
  }
  if (CONTROL_RE.test(title)) {
    throw createError('INVALID_TITLE', 'title must not contain control characters')
  }
}

function assertBody (body) {
  if (typeof body !== 'string') {
    throw createError('INVALID_BODY', 'body must be a string')
  }
  const bytes = byteLength(body)
  if (bytes > constants.MAX_BODY_BYTES) {
    throw createError('INVALID_BODY', 'body must be at most 4096 UTF-8 bytes')
  }
}

function assertPriority (priority) {
  if (!constants.PRIORITIES.includes(priority)) {
    throw createError('INVALID_PRIORITY', 'priority must be low, normal, or high')
  }
}

function assertTime (time) {
  if (typeof time !== 'string' || time.length !== constants.TIME_LENGTH || !TIME_RE.test(time)) {
    throw createError('INVALID_TIME', 'time must be an ISO 8601 UTC timestamp with milliseconds')
  }
  const date = new Date(time)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== time) {
    throw createError('INVALID_TIME', 'time must be a real calendar timestamp')
  }
}

function validateAndCloneData (data) {
  if (!isPlainObject(data)) {
    throw createError('INVALID_DATA', 'data must be a plain JSON object')
  }

  const active = new Set()

  function checkContainerDepth (depth) {
    if (depth > constants.MAX_DATA_DEPTH) {
      throw createError('INVALID_DATA', 'data nesting depth exceeds ' + constants.MAX_DATA_DEPTH)
    }
  }

  function walk (value, depth) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw createError('INVALID_DATA', 'data numbers must be finite')
      }
      return
    }

    if (Array.isArray(value)) {
      checkContainerDepth(depth)
      if (active.has(value)) {
        throw createError('INVALID_DATA', 'data must not contain cycles')
      }
      active.add(value)
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) {
          throw createError('INVALID_DATA', 'data arrays must not be sparse')
        }
        walk(value[i], depth + 1)
      }
      active.delete(value)
      return
    }

    if (!isPlainObject(value)) {
      throw createError('INVALID_DATA', 'data must contain only JSON values')
    }
    checkContainerDepth(depth)
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw createError('INVALID_DATA', 'data must not contain symbol keys')
    }
    if (active.has(value)) {
      throw createError('INVALID_DATA', 'data must not contain cycles')
    }

    active.add(value)
    for (const key of Object.keys(value)) {
      if (DANGEROUS_DATA_KEYS.has(key)) {
        throw createError('INVALID_DATA', 'data must not contain prototype-polluting keys')
      }
      walk(value[key], depth + 1)
    }
    active.delete(value)
  }

  walk(data, 1)

  const json = JSON.stringify(data)
  if (byteLength(json) > constants.MAX_DATA_BYTES) {
    throw createError('INVALID_DATA', 'data must be at most 2048 UTF-8 bytes when serialized')
  }

  return JSON.parse(json)
}

function normalizeSendInput (input) {
  if (!isPlainObject(input)) {
    throw createError('INVALID_NOTIFICATION', 'notification input must be a plain object')
  }
  if (Object.getOwnPropertySymbols(input).length > 0) {
    throw createError('INVALID_NOTIFICATION', 'notification input must not contain symbol keys')
  }

  for (const key of Object.keys(input)) {
    if (!SEND_FIELDS.has(key)) {
      throw createError('INVALID_NOTIFICATION', 'unsupported notification field: ' + key)
    }
  }

  if (!hasOwn(input, 'type')) {
    throw createError('INVALID_NOTIFICATION', 'type is required')
  }
  if (!hasOwn(input, 'title')) {
    throw createError('INVALID_NOTIFICATION', 'title is required')
  }

  let type
  let title
  let body = ''
  let data = {}
  let priority = constants.DEFAULT_PRIORITY

  try {
    assertType(input.type)
    type = input.type
    assertTitle(input.title)
    title = input.title
    if (hasOwn(input, 'body')) {
      assertBody(input.body)
      body = input.body
    }
    if (hasOwn(input, 'data')) {
      data = validateAndCloneData(input.data)
    }
    if (hasOwn(input, 'priority')) {
      assertPriority(input.priority)
      priority = input.priority
    }
  } catch (err) {
    throw createError('INVALID_NOTIFICATION', err.message)
  }

  return { type, title, body, data, priority }
}

function encodeNotification (input, { keyHex, index, now = new Date() } = {}) {
  const normalized = normalizeSendInput(input)

  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw createError('INVALID_NOTIFICATION', 'now must be a valid Date')
  }

  const time = now.toISOString()
  const id = expectedId(keyHex, index)

  const stored = {
    v: constants.FORMAT_VERSION,
    id,
    time,
    type: normalized.type,
    title: normalized.title,
    body: normalized.body,
    data: normalized.data,
    priority: normalized.priority
  }

  const json = JSON.stringify(stored)
  const block = b4a.from(json, 'utf8')

  if (block.byteLength > constants.MAX_BLOCK_BYTES) {
    throw createError(
      'INVALID_NOTIFICATION',
      'encoded notification exceeds ' + constants.MAX_BLOCK_BYTES + ' bytes'
    )
  }

  const publicCopy = {
    id: stored.id,
    time: stored.time,
    type: stored.type,
    title: stored.title,
    body: stored.body,
    data: JSON.parse(JSON.stringify(stored.data)),
    priority: stored.priority
  }

  return { block, notification: publicCopy }
}

function decodeBlock (raw, { keyHex, index } = {}) {
  if (!(raw instanceof Uint8Array)) {
    throw createError('INVALID_FORMAT', 'block must be bytes')
  }
  if (raw.byteLength > constants.MAX_BLOCK_BYTES) {
    throw createError('OVERSIZED_BLOCK', 'block exceeds ' + constants.MAX_BLOCK_BYTES + ' bytes')
  }

  let parsed
  try {
    parsed = JSON.parse(b4a.toString(raw, 'utf8'))
  } catch (err) {
    throw createError('INVALID_JSON', 'block is not valid JSON', err)
  }

  if (!isPlainObject(parsed)) {
    throw createError('INVALID_FORMAT', 'block must be a JSON object')
  }

  const keys = Object.keys(parsed)
  if (keys.length !== STORED_FIELDS.length || !STORED_FIELDS.every((key) => hasOwn(parsed, key))) {
    throw createError('INVALID_FORMAT', 'block must contain exactly the v1 fields')
  }
  if (Object.getOwnPropertySymbols(parsed).length > 0) {
    throw createError('INVALID_FORMAT', 'block must not contain symbol keys')
  }

  if (!Number.isInteger(parsed.v)) {
    throw createError('INVALID_FORMAT', 'v must be an integer')
  }
  if (parsed.v !== constants.FORMAT_VERSION) {
    throw createError('UNSUPPORTED_VERSION', 'unsupported notification format version: ' + parsed.v)
  }

  assertType(parsed.type)
  assertTitle(parsed.title)
  assertBody(parsed.body)
  assertPriority(parsed.priority)
  assertTime(parsed.time)
  const data = validateAndCloneData(parsed.data)

  const expected = expectedId(keyHex, index)
  if (parsed.id !== expected) {
    throw createError('ID_MISMATCH', 'notification id does not match core key and block index')
  }

  return {
    notification: {
      id: expected,
      time: parsed.time,
      type: parsed.type,
      title: parsed.title,
      body: parsed.body,
      data,
      priority: parsed.priority
    }
  }
}

module.exports = {
  PUBLIC_FIELDS,
  STORED_FIELDS,
  isValidKeyHex,
  expectedId,
  parseId,
  validateType,
  validateIdFormat,
  validateAndCloneData,
  normalizeSendInput,
  encodeNotification,
  decodeBlock
}
