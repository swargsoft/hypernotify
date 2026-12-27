const b4a = require('b4a')
const constants = require('./constants')
const { createError } = require('./errors')
const { validateIdFormat, expectedId } = require('./format')

const DELIVERY_FIELDS = ['v', 'index', 'id']
const READ_FIELDS = ['v', 'id']

function hasExactFields (value, fields) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length === fields.length && fields.every((field) => Object.prototype.hasOwnProperty.call(value, field))
}

function encodeDeliveryRecord (index, id) {
  return b4a.from(JSON.stringify({ v: constants.FORMAT_VERSION, index, id }), 'utf8')
}

function decodeDeliveryRecord (raw, expectedIndex, keyHex) {
  if (!(raw instanceof Uint8Array)) {
    throw createError('INVALID_CURSOR', 'delivery record must be bytes')
  }

  let parsed
  try {
    parsed = JSON.parse(b4a.toString(raw, 'utf8'))
  } catch (err) {
    throw createError('INVALID_CURSOR', 'delivery record is not valid JSON', err)
  }

  if (!hasExactFields(parsed, DELIVERY_FIELDS)) {
    throw createError('INVALID_CURSOR', 'delivery record has an invalid shape')
  }
  if (parsed.v !== constants.FORMAT_VERSION) {
    throw createError('INVALID_CURSOR', 'delivery record has an unsupported version')
  }
  if (!Number.isSafeInteger(parsed.index) || parsed.index !== expectedIndex) {
    throw createError('INVALID_CURSOR', 'delivery records must be sequential')
  }
  if (parsed.id === null) {
    return { index: expectedIndex, id: null }
  }
  if (!validateIdFormat(parsed.id, keyHex)) {
    throw createError('INVALID_CURSOR', 'delivery record contains an invalid notification id')
  }
  if (parsed.id !== expectedId(keyHex, expectedIndex)) {
    throw createError('INVALID_CURSOR', 'delivery record id does not match its block index')
  }

  return { index: expectedIndex, id: parsed.id }
}

function encodeReadRecord (id) {
  return b4a.from(JSON.stringify({ v: constants.FORMAT_VERSION, id }), 'utf8')
}

function decodeReadRecord (raw, keyHex) {
  if (!(raw instanceof Uint8Array)) {
    throw createError('INVALID_READ_STATE', 'read-state record must be bytes')
  }

  let parsed
  try {
    parsed = JSON.parse(b4a.toString(raw, 'utf8'))
  } catch (err) {
    throw createError('INVALID_READ_STATE', 'read-state record is not valid JSON', err)
  }

  if (!hasExactFields(parsed, READ_FIELDS)) {
    throw createError('INVALID_READ_STATE', 'read-state record has an invalid shape')
  }
  if (parsed.v !== constants.FORMAT_VERSION) {
    throw createError('INVALID_READ_STATE', 'read-state record has an unsupported version')
  }
  if (!validateIdFormat(parsed.id, keyHex)) {
    throw createError('INVALID_READ_STATE', 'read-state record contains an invalid notification id')
  }

  return parsed.id
}

module.exports = {
  encodeDeliveryRecord,
  decodeDeliveryRecord,
  encodeReadRecord,
  decodeReadRecord
}
