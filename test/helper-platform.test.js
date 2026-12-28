const test = require('brittle')
const fs = require('node:fs/promises')
const path = require('node:path')
const {
  PLATFORMS,
  getPlatformAdapter
} = require('../helper/platform')
const {
  validateHelperConfig
} = require('../helper/config')
const { startHelper } = require('../helper/daemon')
const Hypernotification = require('..')
const { createTestnet, waitFor } = require('./helpers/testnet')
const { makeTempDir, removeDir } = require('./helpers/temp')

const KEY = 'a'.repeat(64)

function expectThrowCode (fn, code) {
  try {
    fn()
    return new Error('expected throw ' + code)
  } catch (err) {
    return err && err.code === code ? null : err
  }
}

function silentLogger () {
  return {
    info: () => {},
    warn: () => {},
    error: () => {}
  }
}

test('helper-platform: selects Linux and Windows adapters automatically and rejects unsupported platforms', function (t) {
  t.alike(PLATFORMS, ['linux', 'win32'])

  const linux = getPlatformAdapter('linux')
  t.is(linux.platform, 'linux')
  t.is(linux.serviceName, 'hypernotification-helper')
  for (const name of ['resolveHelperPaths', 'createNotifier', 'installHelper', 'stopHelper', 'getHelperStatus', 'uninstallHelper']) {
    t.is(typeof linux[name], 'function', 'linux adapter exposes ' + name)
  }

  const win32 = getPlatformAdapter('win32')
  t.is(win32.platform, 'win32')
  t.is(win32.serviceName, 'hypernotification-helper')
  for (const name of ['resolveHelperPaths', 'createNotifier', 'installHelper', 'stopHelper', 'getHelperStatus', 'uninstallHelper']) {
    t.is(typeof win32[name], 'function', 'win32 adapter exposes ' + name)
  }

  for (const platform of ['darwin', 'freebsd', 'aix']) {
    t.is(expectThrowCode(() => getPlatformAdapter(platform), 'UNSUPPORTED_PLATFORM'), null, platform)
  }
})

test('helper-platform: shared config validates Windows drive, UNC, separator and case-insensitive storage separation', function (t) {
  const winConfig = validateHelperConfig({
    v: 1,
    key: KEY.toUpperCase(),
    types: ['message', 'message', 'build.finished'],
    storage: 'C:\\Users\\Alice\\AppData\\Local\\hypernotification-helper\\receiver',
    appStorage: 'D:\\Apps\\Peer Lab\\receiver'
  }, { platform: 'win32' })

  t.alike(winConfig, {
    v: 1,
    key: KEY,
    types: ['message', 'build.finished'],
    storage: 'C:\\Users\\Alice\\AppData\\Local\\hypernotification-helper\\receiver',
    appStorage: 'D:\\Apps\\Peer Lab\\receiver'
  })

  const unc = validateHelperConfig({
    v: 1,
    key: KEY,
    storage: '\\\\server\\share\\helper\\receiver',
    appStorage: '\\\\SERVER\\Share\\app\\receiver'
  }, { platform: 'win32' })
  t.is(unc.storage, '\\\\server\\share\\helper\\receiver')

  const bad = [
    { v: 1, key: KEY, storage: 'relative\\receiver' },
    { v: 1, key: KEY, storage: 'C:relative\\receiver' },
    { v: 1, key: KEY, storage: 'C:\\helper', appStorage: 'relative\\app' }
  ]
  for (const config of bad) {
    t.is(expectThrowCode(() => validateHelperConfig(config, { platform: 'win32' }), 'INVALID_HELPER_CONFIG'), null)
  }

  const conflicts = [
    ['C:\\Data\\Hypernotification', 'c:/data/hypernotification'],
    ['C:\\Data\\Hypernotification\\', 'c:\\data\\hypernotification'],
    ['C:\\Data\\Hypernotification', 'C:\\Data\\Hypernotification\\nested'],
    ['C:\\Data\\Hypernotification\\nested', 'C:\\Data\\Hypernotification'],
    ['C:\\Data\\Hypernotification\\..\\Shared', 'C:\\Data\\Shared'],
    ['\\\\server\\share\\helper', '\\\\SERVER\\SHARE\\HELPER\\nested'],
    ['\\\\server\\share\\helper\\nested', '\\\\server\\SHARE\\helper']
  ]
  for (const [storage, appStorage] of conflicts) {
    t.is(
      expectThrowCode(
        () => validateHelperConfig({ v: 1, key: KEY, storage, appStorage }, { platform: 'win32' }),
        'HELPER_STORAGE_CONFLICT'
      ),
      null,
      storage + ' vs ' + appStorage
    )
  }

  const distinct = validateHelperConfig({
    v: 1,
    key: KEY,
    storage: 'C:\\Data\\Hypernotification',
    appStorage: 'D:\\Data\\Hypernotification'
  }, { platform: 'win32' })
  t.is(distinct.storage, 'C:\\Data\\Hypernotification')

  const prefix = validateHelperConfig({
    v: 1,
    key: KEY,
    storage: 'C:\\Data\\Hypernotification-helper',
    appStorage: 'C:\\Data\\Hypernotification'
  }, { platform: 'win32' })
  t.is(prefix.storage, 'C:\\Data\\Hypernotification-helper')
})

test('helper-platform: daemon uses the selected platform adapter notifier by default', async function (t) {
  const net = await createTestnet()
  const dir = await makeTempDir('hypernotification-platform-daemon-')
  const sender = new Hypernotification(path.join(dir, 'sender'), { dht: net.createNode() })
  let helper = null

  try {
    await sender.ready()
    await sender.listen()

    const popups = []
    const logger = silentLogger()
    let createCalls = 0
    let notifierOptions = null
    const fakeAdapter = {
      platform: 'win32',
      createNotifier (options) {
        createCalls++
        notifierOptions = options
        return {
          notify: async (notification) => { popups.push(notification) }
        }
      }
    }

    helper = await startHelper({
      v: 1,
      key: sender.key,
      storage: path.join(dir, 'helper')
    }, {
      createDht: () => net.createNode(),
      adapter: fakeAdapter,
      logger,
      notifierOptions: { marker: 'custom' }
    })

    t.ok(notifierOptions, 'adapter notifier receives options')
    t.is(notifierOptions.logger, logger, 'daemon passes its logger to the platform notifier')
    t.is(notifierOptions.marker, 'custom', 'custom notifier options are preserved')

    const sent = await sender.send({ type: 'message', title: 'Adapter popup', body: 'native path' })
    await waitFor(() => popups.length === 1, { message: 'adapter notifier popup' })
    t.is(createCalls, 1)
    t.is(popups[0].id, sent.id)
    t.is(popups[0].title, 'Adapter popup')
  } finally {
    if (helper) await helper.close().catch(() => {})
    await sender.close().catch(() => {})
    await net.destroy().catch(() => {})
    await removeDir(dir)
  }
})

test('helper-platform: core src and package entry stay free of OS helper code', async function (t) {
  const root = path.resolve(__dirname, '..')
  const srcDir = path.join(root, 'src')
  const files = await fs.readdir(srcDir)
  const contents = [await fs.readFile(path.join(root, 'index.js'), 'utf8')]
  for (const file of files) {
    if (file.endsWith('.js')) contents.push(await fs.readFile(path.join(srcDir, file), 'utf8'))
  }
  const all = contents.join('\n')
  t.is(all.includes('helper/platform'), false)
  t.is(all.includes('notify-send'), false)
  t.is(all.includes('powershell.exe'), false)
  t.is(all.includes('systemctl'), false)
  t.is(all.includes("require('node:child_process')"), false)
})
