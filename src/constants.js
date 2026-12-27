module.exports = Object.freeze({
  FORMAT_VERSION: 1,
  CORE_NAME: 'hypernotification',
  DELIVERY_CORE_PREFIX: 'hypernotification-delivery-',
  READ_CORE_PREFIX: 'hypernotification-read-',
  MAX_BLOCK_BYTES: 16384,
  MAX_TYPE_BYTES: 64,
  MAX_TITLE_BYTES: 256,
  MAX_BODY_BYTES: 4096,
  MAX_DATA_BYTES: 2048,
  MAX_DATA_DEPTH: 8,
  MAX_TYPES: 128,
  TIME_LENGTH: 24,
  DEFAULT_LIST_LIMIT: 50,
  MAX_LIST_LIMIT: 500,
  PRIORITIES: Object.freeze(['low', 'normal', 'high']),
  DEFAULT_PRIORITY: 'normal'
})
