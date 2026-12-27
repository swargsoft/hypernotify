const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

async function makeTempDir (prefix = 'hypernotification-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

async function removeDir (dir) {
  if (!dir) return
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

module.exports = { makeTempDir, removeDir }
