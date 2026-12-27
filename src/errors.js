class HypernotificationError extends Error {
  constructor (code, message, cause) {
    super(message)
    this.name = 'HypernotificationError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

function createError (code, message, cause) {
  return new HypernotificationError(code, message, cause)
}

module.exports = {
  HypernotificationError,
  createError
}
