/* global window, document, TextDecoder */
// Renderer script (plain browser script, no ESM imports). All app logic lives in
// the Bare worker; this UI only talks through window.bridge worker IPC.
;(function () {
  const bridge = window.bridge
  const worker = '/workers/main.js'

  async function start () {
    const value = await bridge.startWorker(worker)

    const keyInput = document.getElementById('key')
    const typesInput = document.getElementById('types')
    const status = document.getElementById('status')
    const roleLabel = document.getElementById('role-label')
    const keyLabel = document.getElementById('key-label')
    const senderPanel = document.getElementById('sender-panel')
    const receiverPanel = document.getElementById('receiver-panel')

    bridge.onWorkerIPC(worker, (data) => {
      let message
      try {
        message = JSON.parse(new TextDecoder('utf-8').decode(data))
      } catch {
        return
      }

      if (!message || typeof message !== 'object') return

      if (message.type === 'ready') {
        roleLabel.textContent = 'Running as ' + message.role
        keyLabel.textContent = message.key
        senderPanel.classList.toggle('hidden', message.role !== 'sender')
        receiverPanel.classList.toggle('hidden', message.role !== 'receiver')
        status.textContent = ''
        if (message.role === 'sender') {
          status.textContent = 'Sender is listening. Share the key with receiver apps.'
        } else {
          refreshInbox()
        }
        return
      }

      if (message.type === 'notifications') {
        renderNotifications(message.items || [], message.unread || 0)
        return
      }

      if (message.type === 'sent') {
        status.textContent = 'Sent ' + message.notification.id
        return
      }

      if (message.type === 'warning') {
        status.textContent = 'Skipped invalid block ' + message.warning.index + ': ' + message.warning.code
        return
      }

      if (message.type === 'error') {
        status.textContent = 'Error ' + message.code + ': ' + message.message
      }
    })

    document.getElementById('init-btn').onclick = () => {
      const key = keyInput.value.trim()
      const typeText = typesInput.value.trim()
      const message = { type: 'init' }
      if (key) {
        message.key = key
        if (typeText) {
          message.types = typeText.split(',').map((value) => value.trim()).filter(Boolean)
        }
      }
      status.textContent = 'Starting…'
      bridge.writeWorkerIPC(worker, JSON.stringify(message))
    }

    document.getElementById('refresh-btn').onclick = refreshInbox

    document.getElementById('send-btn').onclick = () => {
      let data
      try {
        data = JSON.parse(document.getElementById('send-data').value || '{}')
      } catch (err) {
        status.textContent = 'Data must be valid JSON: ' + err.message
        return
      }
      const notification = {
        type: document.getElementById('send-type').value.trim(),
        title: document.getElementById('send-title').value,
        body: document.getElementById('send-body').value,
        data,
        priority: document.getElementById('send-priority').value
      }
      bridge.writeWorkerIPC(worker, JSON.stringify({ type: 'send', notification }))
    }

    function refreshInbox () {
      bridge.writeWorkerIPC(worker, JSON.stringify({ type: 'list' }))
    }

    function renderNotifications (items, unread) {
      document.getElementById('unread-count').textContent = String(unread)
      const container = document.getElementById('notifications')
      container.textContent = ''
      if (items.length === 0) {
        const empty = document.createElement('p')
        empty.className = 'meta'
        empty.textContent = 'No delivered notifications yet.'
        container.appendChild(empty)
        return
      }
      for (const item of items) {
        const row = document.createElement('div')
        row.className = 'notification'

        const title = document.createElement('strong')
        title.textContent = item.title + (item.read ? ' (read)' : '')
        row.appendChild(title)

        const meta = document.createElement('div')
        meta.className = 'meta'
        meta.textContent = item.type + ' · ' + item.priority + ' · ' + item.time + ' · ' + item.id
        row.appendChild(meta)

        if (item.body) {
          const body = document.createElement('div')
          body.textContent = item.body
          row.appendChild(body)
        }

        if (!item.read) {
          const button = document.createElement('button')
          button.textContent = 'Mark as read'
          button.onclick = () => {
            bridge.writeWorkerIPC(worker, JSON.stringify({ type: 'markRead', id: item.id }))
          }
          row.appendChild(button)
        }

        container.appendChild(row)
      }
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    start().catch((err) => {
      console.error(err)
    })
  })
})()
