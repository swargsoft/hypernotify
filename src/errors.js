class HyperNotifyError extends Error {
  constructor (code, message, cause) {
    super(message)
    this.name = 'HyperNotifyError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

export { createError, HyperNotifyError }

function createError (code, message, cause) {
  return new HyperNotifyError(code, message, cause)
}