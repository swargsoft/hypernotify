'use strict'

const service = require('../service')
const notifier = require('../notifier')

function createLinuxAdapter () {
  return {
    platform: 'linux',
    serviceName: service.SERVICE_NAME,
    resolveHelperPaths: service.resolveHelperPaths,
    createNotifier: notifier.createNotifier,
    installHelper: service.installHelper,
    stopHelper: service.stopHelper,
    getHelperStatus: service.getHelperStatus,
    uninstallHelper: service.uninstallHelper
  }
}

module.exports = {
  createLinuxAdapter
}
