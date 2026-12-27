const test = require('brittle')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')

test('module: package is CommonJS and exports the constructor', function (t) {
  const pkg = require('../package.json')
  t.is(pkg.version, '0.1.0')
  t.absent(pkg.type === 'module')
  t.is(pkg.main, 'index.js')
  t.ok(pkg.exports && pkg.exports['.'])
  t.is(pkg.exports['.'].require, './index.js')
  t.is(pkg.exports['.'].bare, './index.js')
  t.is(pkg.exports['.'].node, './index.js')
  t.is(pkg.exports['.'].default, './index.js')

  const Hypernotification = require('..')
  t.is(typeof Hypernotification, 'function')
  const selfReference = require('hypernotification')
  t.is(selfReference, Hypernotification)

  const runtimeFiles = [
    path.join(ROOT, 'index.js'),
    path.join(ROOT, 'src', 'constants.js'),
    path.join(ROOT, 'src', 'errors.js'),
    path.join(ROOT, 'src', 'format.js'),
    path.join(ROOT, 'src', 'state.js'),
    path.join(ROOT, 'src', 'hypernotification.js')
  ]

  for (const file of runtimeFiles) {
    const source = fs.readFileSync(file, 'utf8')
    t.absent(/^\s*import\s/m.test(source), path.basename(file) + ' uses no ESM import')
    t.absent(/^\s*export\s/m.test(source), path.basename(file) + ' uses no ESM export')
    t.absent(source.includes("require('node:"), path.basename(file) + ' uses no node: built-in')
    t.absent(source.includes('require("node:'), path.basename(file) + ' uses no node: built-in')
  }
})
