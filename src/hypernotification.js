const b4a = require('b4a')
const { EventEmitter } = require('bare-events')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')

const constants = require('./constants')
const { createError } = require('./errors')
const {
  encodeNotification,
  decodeBlock,
  validateType,
  validateIdFormat,
  parseId,
  expectedId
} = require('./format')
const {
  encodeDeliveryRecord,
  decodeDeliveryRecord,
  encodeReadRecord,
  decodeReadRecord
} = require('./state')

function isObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isValidStorage (storage) {
  if (typeof storage === 'string') return storage.trim().length > 0
  return isObject(storage)
}

function normalizeKey (key) {
  if (typeof key === 'string') {
    if (!/^[0-9a-fA-F]{64}$/.test(key)) {
      throw createError('INVALID_KEY', 'key must be a 64-character hex string or 32 bytes')
    }
    return {
      bytes: b4a.from(key.toLowerCase(), 'hex'),
      hex: key.toLowerCase()
    }
  }

  if (key instanceof Uint8Array) {
    if (key.byteLength !== 32) {
      throw createError('INVALID_KEY', 'key must be exactly 32 bytes')
    }
    const copied = b4a.from(key)
    return {
      bytes: copied,
      hex: b4a.toString(copied, 'hex')
    }
  }

  throw createError('INVALID_KEY', 'key must be a 64-character hex string or 32 bytes')
}

function normalizeTypes (types) {
  if (!Array.isArray(types)) {
    throw createError('INVALID_TYPES', 'types must be an array of notification types')
  }
  if (types.length > constants.MAX_TYPES) {
    throw createError('INVALID_TYPES', 'types must contain at most ' + constants.MAX_TYPES + ' entries')
  }
  const result = new Set()
  for (const type of types) {
    if (!validateType(type)) {
      throw createError('INVALID_TYPES', 'types contains an invalid notification type')
    }
    result.add(type)
  }
  return result
}

class Hypernotification extends EventEmitter {
  constructor (storage, options = {}) {
    super()

    this._storage = storage
    this._options = options
    this._optionError =
      options === undefined || options === null || isObject(options)
        ? null
        : createError('INVALID_STORAGE', 'options must be an object')

    if (options === null) this._options = {}

    this._readyPromise = null
    this._readySettled = false
    this._listenPromise = null
    this._closePromise = null
    this._closed = false
    this._closing = false
    this._listening = false

    this._store = null
    this._core = null
    this._deliveryCore = null
    this._readCore = null
    this._swarm = null
    this._discovery = null

    this._isReceiver = false
    this._keyHex = null
    this._types = null

    this._deliveredByIndex = []
    this._deliveredIndexById = new Map()
    this._persistedReadIds = new Set()
    this._pendingReads = new Map()
    this._pendingWrites = new Set()

    this._sendTail = Promise.resolve()
    this._drainPromise = null
    this._drainAgain = false

    this._coreOnAppend = null
    this._coreOnPeerAdd = null
    this._rediscoverTimer = null
  }

  get key () {
    return this._keyHex
  }

  ready () {
    if (this._closed || this._closing) {
      return Promise.reject(createError('CLOSED', 'instance is closed'))
    }
    if (this._readyPromise !== null) return this._readyPromise

    this._readyPromise = this._open()
      .then(() => {
        this._readySettled = true
      })
      .catch((err) => {
        this._readySettled = true
        throw err
      })

    return this._readyPromise
  }

  async _open () {
    if (this._optionError) throw this._optionError
    if (!isValidStorage(this._storage)) {
      throw createError('INVALID_STORAGE', 'storage must be a non-empty path string or storage object')
    }

    const options = this._options || {}
    const hasKey = Object.prototype.hasOwnProperty.call(options, 'key') && options.key !== undefined
    const hasTypes = Object.prototype.hasOwnProperty.call(options, 'types') && options.types !== undefined

    let normalizedKey = null
    if (hasKey) {
      normalizedKey = normalizeKey(options.key)
    }

    let typeSet = null
    if (hasTypes) {
      if (!hasKey) {
        throw createError('INVALID_TYPES', 'types can only be used by a receiver')
      }
      typeSet = normalizeTypes(options.types)
    }

    let store
    try {
      store = new Corestore(this._storage)
      this._store = store
      await store.ready()
    } catch (err) {
      if (err && err.code) throw err
      throw createError('INVALID_STORAGE', 'could not open storage', err)
    }

    if (this._closing) throw createError('CLOSED', 'instance is closed')

    this._isReceiver = hasKey

    if (hasKey) {
      this._keyHex = normalizedKey.hex
      this._types = typeSet

      this._core = store.get({ key: normalizedKey.bytes })
      await this._core.ready()

      if (this._closing) throw createError('CLOSED', 'instance is closed')

      this._deliveryCore = store.get({
        name: constants.DELIVERY_CORE_PREFIX + normalizedKey.hex
      })
      await this._deliveryCore.ready()

      await this._loadDeliveryLedger(normalizedKey.hex)

      if (this._closing) throw createError('CLOSED', 'instance is closed')

      this._readCore = store.get({
        name: constants.READ_CORE_PREFIX + normalizedKey.hex
      })
      await this._readCore.ready()

      await this._loadReadState(normalizedKey.hex)

      if (this._closing) throw createError('CLOSED', 'instance is closed')

      this._attachCoreListeners()
    } else {
      this._types = null
      this._core = store.get({ name: constants.CORE_NAME })
      await this._core.ready()

      if (this._closing) throw createError('CLOSED', 'instance is closed')

      this._keyHex = b4a.toString(this._core.key, 'hex')
    }
  }

  async _loadDeliveryLedger (keyHex) {
    const records = []
    const ids = new Map()

    for (let index = 0; index < this._deliveryCore.length; index++) {
      const raw = await this._deliveryCore.get(index, { wait: false })
      const record = decodeDeliveryRecord(raw, index, keyHex)
      records.push(record.id)
      if (record.id !== null) ids.set(record.id, index)
    }

    this._deliveredByIndex = records
    this._deliveredIndexById = ids
  }

  async _loadReadState (keyHex) {
    const ids = new Set()

    for (let index = 0; index < this._readCore.length; index++) {
      const raw = await this._readCore.get(index, { wait: false })
      const id = decodeReadRecord(raw, keyHex)
      if (ids.has(id)) {
        throw createError('INVALID_READ_STATE', 'read-state record is duplicated')
      }
      if (!this._deliveredIndexById.has(id)) {
        throw createError('INVALID_READ_STATE', 'read-state record refers to an undelivered notification')
      }
      ids.add(id)
    }

    this._persistedReadIds = ids
  }

  _attachCoreListeners () {
    this._coreOnAppend = () => {
      if (!this._closing && this._listening) this._scheduleDrain()
    }
    this._coreOnPeerAdd = () => {
      if (this._closing) return
      this._core.update({ wait: false }).catch(() => {})
      if (this._listening) this._scheduleDrain()
    }
    this._core.on('append', this._coreOnAppend)
    this._core.on('peer-add', this._coreOnPeerAdd)
  }

  _detachCoreListeners () {
    if (!this._core) return
    if (this._coreOnAppend) this._core.off('append', this._coreOnAppend)
    if (this._coreOnPeerAdd) this._core.off('peer-add', this._coreOnPeerAdd)
    this._coreOnAppend = null
    this._coreOnPeerAdd = null
  }

  _requireReady () {
    if (this._closed || this._closing) {
      throw createError('CLOSED', 'instance is closed')
    }
    if (!this._readySettled) {
      throw createError('NOT_READY', 'call ready() and await it first')
    }
  }

  listen () {
    try {
      this._requireReady()
    } catch (err) {
      return Promise.reject(err)
    }
    if (this._listenPromise !== null) return this._listenPromise

    this._listenPromise = this._listen()
    return this._listenPromise
  }

  async _listen () {
    if (this._closing) throw createError('CLOSED', 'instance is closed')

    let swarm
    try {
      swarm = new Hyperswarm(this._options && this._options.dht ? { dht: this._options.dht } : {})
      this._swarm = swarm
      swarm.on('error', () => {})

      swarm.on('connection', (connection) => {
        connection.on('error', () => {})
        try {
          const replication = this._store.replicate(connection)
          if (replication && typeof replication.on === 'function') {
            replication.on('error', () => {})
          }
        } catch {
          // Connection churn or closing state must not become an unhandled error.
        }
        if (this._isReceiver && !this._closing) {
          if (this._core) this._core.update({ wait: false }).catch(() => {})
          if (this._listening) this._scheduleDrain()
        }
      })

      const topic = this._core.discoveryKey
      const discovery = swarm.join(topic, {
        server: true,
        client: this._isReceiver
      })
      this._discovery = discovery

      await discovery.flushed()

      if (this._closing) throw createError('CLOSED', 'instance is closed')

      this._listening = true

      if (this._isReceiver) {
        this._core.update({ wait: false }).catch(() => {})
        this._scheduleDrain()
        this._startRediscovery()
      }
    } catch (err) {
      if (this._closing) throw createError('CLOSED', 'instance is closed')
      throw err
    }
  }

  send (input) {
    try {
      this._requireReady()
    } catch (err) {
      return Promise.reject(err)
    }
    if (this._isReceiver) {
      return Promise.reject(createError('NOT_WRITABLE', 'receivers cannot send notifications'))
    }

    const run = async () => {
      if (this._closing) throw createError('CLOSED', 'instance is closed')
      const keyHex = this._keyHex
      const index = this._core.length
      const encoded = encodeNotification(input, {
        keyHex,
        index,
        now: new Date()
      })
      await this._core.append(encoded.block)
      return encoded.notification
    }

    const operation = this._sendTail.then(run, run)
    this._sendTail = operation.catch(() => {})
    return operation
  }

  _startRediscovery () {
    this._stopRediscovery()
    const schedule = () => {
      if (this._closing || !this._listening) return
      this._rediscoverTimer = setTimeout(() => {
        this._rediscoverTimer = null
        if (this._closing || !this._listening || !this._discovery) return
        this._discovery.refresh().catch(() => {})
        if (this._core) this._core.update({ wait: false }).catch(() => {})
        this._scheduleDrain()
        schedule()
      }, 1000)
    }
    schedule()
  }

  _stopRediscovery () {
    if (this._rediscoverTimer !== null) {
      clearTimeout(this._rediscoverTimer)
      this._rediscoverTimer = null
    }
  }

  _scheduleDrain () {
    if (!this._isReceiver || this._closing || !this._listening) return
    if (this._drainPromise !== null) {
      this._drainAgain = true
      return
    }

    this._drainPromise = this._runDrain()
  }

  async _runDrain () {
    try {
      do {
        this._drainAgain = false
        await this._drainAvailable()
      } while (this._drainAgain && !this._closing)
    } catch {
      // Background replication failures are contained; future core/network
      // events will schedule another drain attempt.
    } finally {
      this._drainPromise = null
      if (this._drainAgain && !this._closing) {
        this._drainAgain = false
        this._scheduleDrain()
      }
    }
  }

  async _drainAvailable () {
    while (!this._closing) {
      const index = this._deliveredByIndex.length
      if (index >= this._core.length) return

      let raw
      try {
        raw = await this._core.get(index, { wait: true })
      } catch {
        return
      }

      if (this._closing) return

      let notification = null
      let warning = null

      try {
        const decoded = decodeBlock(raw, { keyHex: this._keyHex, index })
        const candidate = decoded.notification
        if (this._types === null || this._types.has(candidate.type)) {
          notification = candidate
        }
      } catch (err) {
        warning = {
          code: (err && err.code) || 'INVALID_FORMAT',
          message: (err && err.message) || 'invalid notification block',
          index
        }
      }

      const id = notification ? notification.id : null
      this._deliveredByIndex.push(id)
      if (id !== null) this._deliveredIndexById.set(id, index)

      let listenerError = null
      try {
        if (notification) {
          this.emit('notification', notification)
        } else if (warning) {
          this.emit('warning', warning)
        }
      } catch (err) {
        listenerError = err
      }

      const append = Promise.resolve(this._deliveryCore.append(encodeDeliveryRecord(index, id)))
      await this._trackWrite(append)

      if (listenerError) throw listenerError
    }
  }

  _trackWrite (promise) {
    const tracked = Promise.resolve(promise)
    this._pendingWrites.add(tracked)
    const remove = () => this._pendingWrites.delete(tracked)
    tracked.then(remove, remove)
    return tracked
  }

  markAsRead (id) {
    try {
      this._requireReady()
      if (!this._isReceiver) {
        throw createError('NOT_RECEIVER', 'read state is only available to receivers')
      }
      if (!validateIdFormat(id, this._keyHex)) {
        throw createError('INVALID_ID', 'id must belong to this receiver core')
      }
    } catch (err) {
      return Promise.reject(err)
    }

    const index = this._deliveredIndexById.get(id)
    if (index === undefined) {
      return Promise.reject(createError('NOTIFICATION_NOT_FOUND', 'notification has not been delivered'))
    }

    if (this._persistedReadIds.has(id)) return Promise.resolve()
    if (this._pendingReads.has(id)) return this._pendingReads.get(id)

    const operation = (async () => {
      const tracked = this._trackWrite(
        Promise.resolve(this._readCore.append(encodeReadRecord(id)))
      )
      await tracked
      this._persistedReadIds.add(id)
    })()

    this._pendingReads.set(id, operation)
    operation.finally(() => {
      this._pendingReads.delete(id)
    }).catch(() => {})

    return operation
  }

  unreadCount () {
    try {
      this._requireReady()
      if (!this._isReceiver) {
        throw createError('NOT_RECEIVER', 'read state is only available to receivers')
      }
    } catch (err) {
      return Promise.reject(err)
    }

    let count = 0
    for (const id of this._deliveredByIndex) {
      if (id !== null && !this._persistedReadIds.has(id)) count++
    }
    return Promise.resolve(count)
  }

  list (options) {
    try {
      this._requireReady()
      if (!this._isReceiver) {
        throw createError('NOT_RECEIVER', 'read state is only available to receivers')
      }
      this._validateListOptions(options)
    } catch (err) {
      return Promise.reject(err)
    }

    return this._list(options || {})
  }

  _validateListOptions (options) {
    if (options === undefined) return
    if (!isObject(options)) {
      throw createError('INVALID_LIST_OPTIONS', 'list options must be an object')
    }
    const keys = Object.keys(options)
    for (const key of keys) {
      if (key !== 'type' && key !== 'limit') {
        throw createError('INVALID_LIST_OPTIONS', 'unknown list option: ' + key)
      }
    }
    if (Object.prototype.hasOwnProperty.call(options, 'type') && options.type !== undefined) {
      if (!validateType(options.type)) {
        throw createError('INVALID_LIST_OPTIONS', 'list type must be a valid notification type')
      }
    }
    if (Object.prototype.hasOwnProperty.call(options, 'limit') && options.limit !== undefined) {
      const limit = options.limit
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > constants.MAX_LIST_LIMIT
      ) {
        throw createError(
          'INVALID_LIST_OPTIONS',
          'list limit must be an integer between 1 and ' + constants.MAX_LIST_LIMIT
        )
      }
    }
  }

  async _list (options) {
    const typeFilter =
      Object.prototype.hasOwnProperty.call(options, 'type') && options.type !== undefined
        ? options.type
        : null
    const limit =
      Object.prototype.hasOwnProperty.call(options, 'limit') && options.limit !== undefined
        ? options.limit
        : constants.DEFAULT_LIST_LIMIT

    if (typeFilter !== null && this._types !== null && !this._types.has(typeFilter)) {
      return []
    }

    const results = []

    for (let index = this._deliveredByIndex.length - 1; index >= 0 && results.length < limit; index--) {
      const id = this._deliveredByIndex[index]
      if (id === null) continue
      if (this._closed || this._closing) {
        throw createError('CLOSED', 'instance is closed')
      }

      let raw
      try {
        raw = await this._core.get(index, { wait: false })
      } catch {
        continue
      }

      let notification
      try {
        notification = decodeBlock(raw, { keyHex: this._keyHex, index }).notification
      } catch {
        continue
      }
      if (notification.id !== id) continue
      if (typeFilter !== null && notification.type !== typeFilter) continue

      results.push({
        id: notification.id,
        time: notification.time,
        type: notification.type,
        title: notification.title,
        body: notification.body,
        data: notification.data,
        priority: notification.priority,
        read: this._persistedReadIds.has(notification.id)
      })
    }

    return results
  }

  close () {
    if (this._closePromise !== null) return this._closePromise
    this._closing = true
    this._closed = true
    this._listening = false
    this._stopRediscovery()
    this._closePromise = this._closeResources()
    return this._closePromise
  }

  async _closeResources () {
    if (this._readyPromise !== null) {
      try {
        await this._readyPromise
      } catch {
        // Ready may have been aborted by this close.
      }
    }

    this._detachCoreListeners()

    if (this._discovery) {
      try {
        await this._discovery.destroy()
      } catch {
        // Ignore teardown errors.
      }
      this._discovery = null
    }

    if (this._swarm) {
      try {
        await this._swarm.destroy()
      } catch {
        // Ignore teardown errors.
      }
      this._swarm = null
    } else if (this._options && this._options.dht) {
      try {
        await this._options.dht.destroy({ force: true })
      } catch {
        // Ignore teardown errors.
      }
    }

    if (this._listenPromise) {
      try {
        await this._listenPromise
      } catch {
        // A listen interrupted by close rejects its caller.
      }
      this._listenPromise = null
    }

    if (this._core) {
      try {
        await this._core.close()
      } catch {
        // Ignore teardown errors.
      }
    }

    if (this._drainPromise) {
      try {
        await this._drainPromise
      } catch {
        // Background drain is contained during close.
      }
      this._drainPromise = null
    }

    while (this._pendingWrites.size > 0) {
      const pending = [...this._pendingWrites]
      await Promise.allSettled(pending)
    }

    if (this._pendingReads.size > 0) {
      await Promise.allSettled([...this._pendingReads.values()])
    }

    if (this._deliveryCore) {
      try {
        await this._deliveryCore.close()
      } catch {
        // Ignore teardown errors.
      }
      this._deliveryCore = null
    }

    if (this._readCore) {
      try {
        await this._readCore.close()
      } catch {
        // Ignore teardown errors.
      }
      this._readCore = null
    }

    if (this._store) {
      try {
        await this._store.close()
      } catch {
        // Ignore teardown errors.
      }
      this._store = null
    }

    this._core = null
  }
}

module.exports = Hypernotification
