# Integrating `hypernotification` into another app

This guide explains how to use `hypernotification` as the notification/event layer of an
existing application — including message notifications, subscription changes, job/app events,
desktop popups, an in-app inbox, and multiple event types.

---

## 1. The short answer

`hypernotification` does **not** automatically know what happens inside your app. Your app emits
events; you route those events through one small notification service that calls
`sender.send(...)`.

```text
App event happens
    │
    ▼
Your notification service / event bus
    │  maps event -> { type, title, body, data, priority }
    ▼
Hypernotification sender.send(...)
    │  validates, adds id + time, appends one Hypercore block
    ▼
Hyperswarm + Hypercore replication
    │
    ▼
Receivers get 'notification' events
    │
    ▼
Your receiver router decides:
  - desktop popup?
  - in-app toast?
  - inbox list?
  - update unread badge?
  - trigger domain logic?
```

Every notification is one event of a chosen `type`. Message notifications, subscription events,
task events, app/system events, etc. all use the same sender and can be filtered by receivers
using `types`.

The package is **single-writer per sender core**: one sender instance/key writes one log. If
multiple independent peers need to publish, either:

1. route all app notifications through one producer service that owns the sender key, or
2. give each publishing peer their own sender key and have receivers subscribe to each key.

Read the "Choosing a producer/key model" section below before designing your integration.

---

## 2. How to capture every notification in an app

### Step 1: Create one notification publisher service

Instead of calling `sender.send()` in many unrelated places, create a small module that owns the
sender and exposes event-specific helper methods.

```js
// lib/notification-service.js
const Hypernotification = require('hypernotification')

class NotificationService {
  constructor (storage) {
    this.sender = new Hypernotification(storage)
  }

  async start () {
    await this.sender.ready()
    await this.sender.listen()
    return this.sender.key
  }

  async publish ({
    type,
    title,
    body = '',
    data = {},
    priority = 'normal'
  }) {
    try {
      return await this.sender.send({ type, title, body, data, priority })
    } catch (err) {
      // A bad event should not crash the app.
      console.error('notification publish failed:', err.code || err.message)
      return null
    }
  }

  async stop () {
    await this.sender.close()
  }
}

module.exports = NotificationService
```

Keep the service alive while receivers need live notifications or catch-up. Calling
`listen()` is what makes newly appended notifications reachable.

### Step 2: Connect your app's existing events to it

Example app modules:

```js
// Message received / sent in the app
async function onChatMessage (notificationService, message) {
  await notificationService.publish({
    type: 'chat.message',
    title: 'New message from ' + message.fromName,
    body: message.preview.slice(0, 200),
    data: {
      conversationId: message.conversationId,
      messageId: message.id,
      senderId: message.fromId
    },
    priority: message.mentionedMe ? 'high' : 'normal'
  })
}

// User subscribed to something
async function onSubscriptionCreated (notificationService, subscription) {
  await notificationService.publish({
    type: 'subscription.created',
    title: 'Subscription created',
    body: subscription.planName,
    data: {
      subscriptionId: subscription.id,
      plan: subscription.planCode,
      status: 'active'
    },
    priority: 'normal'
  })
}

// Job/task completed or failed
async function onJobFinished (notificationService, job) {
  await notificationService.publish({
    type: job.ok ? 'job.completed' : 'job.failed',
    title: job.ok ? 'Job completed' : 'Job failed',
    body: job.name,
    data: {
      jobId: job.id,
      durationMs: job.durationMs,
      error: job.ok ? null : job.errorCode
    },
    priority: job.ok ? 'normal' : 'high'
  })
}

// Any other app event
async function onAppEvent (notificationService, event) {
  await notificationService.publish({
    type: 'app.event',
    title: event.title,
    body: event.message || '',
    data: {
      eventName: event.name,
      entityId: event.entityId,
      route: event.route
    }
  })
}
```

You can also bridge an existing event emitter:

```js
function attachEventBridge (appEvents, notificationService) {
  appEvents.on('chat.message', (message) => {
    onChatMessage(notificationService, message)
  })
  appEvents.on('subscription.created', (subscription) => {
    onSubscriptionCreated(notificationService, subscription)
  })
  appEvents.on('job.finished', (job) => {
    onJobFinished(notificationService, job)
  })
}
```

The key idea: **all notification-worthy app events go through `publish()`**. That gives one place
for validation, formatting, priority rules, logging, and error containment.

---

## 3. Choosing a producer/key model

`hypernotification` has one writable Hypercore per sender instance (one sender key). Decide how
your app maps to that:

| App model | How to implement | Good for |
| --- | --- | --- |
| Single app/system feed | One process/service owns one sender; every module calls its `publish()` | Desktop app, local tool, team service, build system, one app instance broadcasting status |
| Per-user or per-device feed | Each user/device creates its own sender; others subscribe to that key | P2P chat peers, personal devices, independent agents |
| Per-topic/channel feed | One key per topic (messages, billing, system) or one feed with different `type` values | Separate subscription preferences and independent histories |
| Central designated writer in a P2P app | P2P peers send events to one writer process/leader that owns the sender key; that writer publishes to the shared feed | Apps needing one ordered notification history but multiple event origins |

### Important: no multi-writer core

Two different processes cannot both append to the same sender core/key. If several P2P peers
need to produce notifications:

- give each peer its own sender key, and have the app's receiver registry subscribe to the keys
  it cares about, **or**
- route events to a single writer service that owns the key.

### Subscriptions are an app concept

In this package, subscribing means creating a receiver instance for a sender key:

```js
const receiver = new Hypernotification(storageDirForThatSender, {
  key: senderKey,
  types: ['chat.message', 'subscription.created', 'job.completed', 'job.failed']
})
```

- Each sender key should have its own receiver storage directory.
- Do not open two Hypernotification instances against the exact same storage directory at once.
- To unsubscribe, call `receiver.close()`. Delete its local storage only if you also want to lose
  its delivery cursor/read state.
- If you change `types` later on the same storage, previously filtered blocks are not delivered
  retroactively. Use fresh storage to replay history under a new filter. If your UI lets users
  toggle many event categories dynamically, consider receiving the needed types and doing
  display/preference filtering in your app (or using separate sender feeds per category).

---

## 4. Customizing what goes into a notification

The v1 format has fixed top-level fields. You customize notifications by choosing values for
those fields and by putting application-specific details in `data`.

### Fixed vs package-generated vs you-controlled

| Field | Controlled by | Notes |
| --- | --- | --- |
| `v` | Package | Always `1` in stored block; not present in public objects |
| `id` | Package | `<sender-key-hex>:<block-index>`; caller cannot supply it |
| `time` | Package | Sender-clock UTC ISO time with milliseconds; caller cannot supply it |
| `type` | You | Required; 1–64 UTF-8 bytes; trimmed; no control characters |
| `title` | You | Required; 1–256 UTF-8 bytes; no control characters |
| `body` | You | Optional; 0–4096 UTF-8 bytes; default `''`; newlines allowed |
| `data` | You | Optional plain JSON object; default `{}`; compact UTF-8 ≤ 2048 bytes; depth ≤ 8 |
| `priority` | You | Optional `low` / `normal` / `high`; default `normal` |

Extra top-level fields are rejected with `INVALID_NOTIFICATION`. Put custom metadata in `data`.

### Custom `data` rules

`data` must be a plain JSON object containing only:

- strings,
- finite numbers,
- booleans,
- `null`,
- arrays,
- plain objects.

It rejects cycles, `undefined`, functions, symbols, BigInt, `NaN`/`Infinity`, sparse arrays,
non-plain objects, dangerous keys (`__proto__`, `constructor`, `prototype`), nesting beyond 8,
and serialized size over 2048 bytes.

If you need to reference something large (an image, full document, chat history), store a small
reference in `data`:

```json
{
  "conversationId": "conv_123",
  "messageId": "msg_456",
  "route": "/chat/conv_123?message=msg_456"
}
```

Then your app fetches the large object through its normal P2P/app data layer.

### Recommended `type` naming conventions

Use namespaced, stable event names so receiver routing and filters are easy:

| Event | `type` | Example `title` | Example `data` | Priority |
| --- | --- | --- | --- | --- |
| Chat message | `chat.message` | `New message from Asha` | `{ conversationId, messageId, senderId }` | `normal` or `high` on mention |
| Subscription created | `subscription.created` | `Subscription created` | `{ subscriptionId, plan, status }` | `normal` |
| Subscription updated/cancelled | `subscription.updated` / `subscription.cancelled` | `Subscription cancelled` | `{ subscriptionId, reason }` | `normal` or `high` |
| Job finished | `job.completed` / `job.failed` | `Build finished` / `Build failed` | `{ jobId, durationMs, url }` | `normal` / `high` |
| File shared | `file.shared` | `New file shared` | `{ fileId, name, sharedBy }` | `normal` |
| User joined/left | `presence.joined` / `presence.left` | `Asha joined` | `{ userId, roomId }` | `low` or `normal` |
| System alert | `system.alert` | `Storage almost full` | `{ severity, code }` | `high` |
| Generic app event | `app.event` | `Export completed` | `{ eventName, entityId, route }` | `normal` |

You can also create helper functions to enforce per-type payload shapes:

```js
async function notifySubscriptionChanged (service, change) {
  return service.publish({
    type: 'subscription.' + change.action, // created / updated / cancelled
    title: 'Subscription ' + change.action,
    body: change.planName || '',
    data: {
      subscriptionId: change.id,
      plan: change.planCode,
      status: change.status
    },
    priority: change.action === 'cancelled' ? 'high' : 'normal'
  })
}
```

### Customizing display on the receiver side

The package stores raw fields; your receiver/UI decides how to render them:

```js
function renderNotification (notification) {
  const icon = {
    'chat.message': '💬',
    'subscription.created': '✅',
    'subscription.cancelled': '⚠️',
    'job.failed': '❌',
    'system.alert': '🚨'
  }[notification.type] || '🔔'

  return {
    icon,
    title: notification.title,
    body: notification.body,
    urgent: notification.priority === 'high',
    route: notification.data.route || null
  }
}
```

You can localize titles in the sender, in the receiver, or both. Titles/bodies are plain strings;
there is no built-in template engine or image/action field in v1. Put a route/action identifier
in `data` and handle the action in your app.

---

## 5. Receiving and routing all notification types

### Minimal receiver router

```js
const Hypernotification = require('hypernotification')

function createReceiver (storage, senderKey, handlers) {
  const receiver = new Hypernotification(storage, {
    key: senderKey,
    types: Object.keys(handlers).filter((type) => !type.startsWith('_'))
    // omit `types` if you want to receive every type
  })

  receiver.on('notification', async (notification) => {
    const handler = handlers[notification.type] || handlers._default
    if (handler) {
      await handler(notification)
    }
  })

  receiver.on('warning', (warning) => {
    console.warn('skipped malformed block:', warning)
  })

  return receiver
}
```

Example wiring:

```js
const receiver = createReceiver('./data/receiver', senderKey, {
  'chat.message': async (n) => {
    showInAppToast(n.title, n.body)
    unreadBadge.increment()
    chatStore.onIncomingMessage(n.data.conversationId, n.data.messageId)
  },

  'subscription.created': async (n) => {
    subscriptionStore.refresh(n.data.subscriptionId)
  },

  'job.failed': async (n) => {
    showDesktopPopup(n.title, n.body)
  },

  'system.alert': async (n) => {
    showDesktopPopup(n.title, n.body)
  },

  _default: async (n) => {
    showInAppToast(n.title, n.body)
  }
})

await receiver.ready()
await receiver.listen()
```

### Multi-sender subscription manager

If different peers each have their own sender key, keep one receiver per subscription:

```js
class SubscriptionManager {
  constructor (baseDir) {
    this.baseDir = baseDir
    this.subscriptions = new Map()
  }

  async subscribe (senderKey, { types, onNotification, onWarning } = {}) {
    if (this.subscriptions.has(senderKey)) return this.subscriptions.get(senderKey)

    const storage = this.baseDir + '/' + senderKey
    const options = { key: senderKey }
    if (types) options.types = types

    const receiver = new Hypernotification(storage, options)
    receiver.on('notification', (n) => onNotification && onNotification(n))
    receiver.on('warning', (w) => onWarning && onWarning(w))

    await receiver.ready()
    await receiver.listen()

    this.subscriptions.set(senderKey, receiver)
    return receiver
  }

  async unsubscribe (senderKey) {
    const receiver = this.subscriptions.get(senderKey)
    if (!receiver) return
    this.subscriptions.delete(senderKey)
    await receiver.close()
  }

  async closeAll () {
    await Promise.all([...this.subscriptions.values()].map((r) => r.close()))
    this.subscriptions.clear()
  }
}
```

Remember: receivers can serve blocks they already downloaded to other receivers, but catch-up
needs the sender or another online peer holding the missing blocks.

### Inbox, unread badge, and read actions

```js
async function refreshInbox (receiver) {
  const unread = await receiver.unreadCount()
  const items = await receiver.list({ limit: 50 })
  updateInboxUI(items, unread)
}

async function handleOpenNotification (receiver, id) {
  await receiver.markAsRead(id) // persists locally
  await refreshInbox(receiver)
}

async function openConversation (receiver, notification) {
  router.navigate(notification.data.route || ('/chat/' + notification.data.conversationId))
  if (!notification.read) await handleOpenNotification(receiver, notification.id)
}
```

- Delivered notifications start unread.
- `unreadCount()` counts delivered selected notifications not marked read.
- `list()` returns newest first with `read: true/false`.
- `list({ type: 'chat.message', limit: 20 })` filters by type.
- `markAsRead(id)` only works for already delivered notifications.
- Read state is local to this device; it is not sent to the sender.

---

## 6. Example: complete app integration map

Suppose your app has chat, subscriptions, and background jobs:

```text
Chat module ───────────────┐
Subscription module ───────┤──> NotificationService.publish(...)
Job worker ────────────────┤          │
System monitor ────────────┘          ▼
                              Hypernotification sender
                                        │
                                        ▼
                              Hyperswarm + Hypercore
                                        │
                                        ▼
                              Receiver instances
                                        │
                       ┌────────────────┼─────────────────┐
                       ▼                ▼                 ▼
                 In-app toast      Desktop popup      Inbox + badge
                       │                │                 │
                       └────────────────┴─────────────────┘
                                        │
                                        ▼
                            type handlers (chatStore,
                            subscriptionStore, jobStore, ...)
```

Event-to-UI mapping is entirely your decision:

- `priority: 'high'` → desktop popup + sound/vibration + high-priority inbox row.
- `priority: 'normal'` → in-app toast + unread badge.
- `priority: 'low'` → inbox only (no toast).
- `type` → icon, color, grouping, navigation route.
- `data` → entity IDs, deep links, action metadata.

---

## 7. What you can do with `hypernotification`

### 7.1 Live app notifications

Send an event from one app instance and receive it live in another over Hyperswarm. Example:
build finished, message received, subscription changed, file shared.

### 7.2 Offline catch-up

If a receiver was closed while events happened, it drains missed blocks after reconnecting.
Example: close laptop app, sender publishes five events, reopen app later and receive the five
missed events. Requires the sender or another peer with those blocks to be online.

### 7.3 Desktop popups and in-app alerts

Use the `'notification'` event to show:

- OS/Electron desktop popup (`Notification`),
- in-app toast/snackbar,
- unread badge,
- notification center/inbox.

The Electron example in `examples/electron/` shows a worker + Electron main process popup.

### 7.4 Multiple subscription/event feeds

Use `type` to categorize all events in one sender core, or use different sender keys for
different feeds. Receivers can subscribe to all types or select types in the constructor.

### 7.5 Multiple receivers

One sender can reach many receivers. Late receivers catch up on history. Receivers can also
serve downloaded blocks to other receivers when the sender is offline.

### 7.6 Local unread/read management

Each receiver device can track its own unread count and read state with `markAsRead()`,
`unreadCount()`, and `list()` — without notifying or changing anything on the sender.

### 7.7 Simple P2P event/audit history

Because the sender core is append-only and signed, receivers get an ordered, verifiable history
of all notifications/events published by that sender key. Local delete/expiry is not built in,
but you can archive/ignore old events in your app and start a new sender key for a new epoch if
needed.

### 7.8 Cross-runtime support

Use the same CommonJS package in Node tools, Bare, and a `hello-pear-electron` Bare worker, with
Electron main/renderer UI on top.

---

## 8. What else you can build on top (not built in)

`hypernotification` is a small transport/storage primitive. You can build higher-level features
around it in your app:

### 8.1 Notification templates and localization

Store templates in your app keyed by `type`; render `title`/`body` using `data` fields or
translate on the receiver side. Example: sender stores `type: 'chat.message'` with sender name,
receiver renders in the user's locale.

### 8.2 Deep links and action buttons

Put a route/entity ID in `data` and navigate on click:

```js
{ type: 'job.failed', title: 'Build failed', data: { jobId: 'j_42', route: '/jobs/j_42' } }
```

Desktop popup click can focus the window and open that route; in-app rows can offer Retry/Open
actions handled by your app. Action buttons are app-side UI, not a v1 field.

### 8.3 Encryption / confidential notifications

v1 blocks are plaintext to anyone with the sender key. For private content, encrypt `body` and
`data` in your app before calling `send()`, or store only a reference ID in the notification and
fetch the encrypted/access-controlled payload from your own P2P protocol.

### 8.4 User preference filters

Map user settings to `types` when creating receivers, or receive a broader set and apply UI
preferences in the receiver router. Remember filtered blocks are not retroactively delivered if
you later widen a receiver's `types` on the same storage.

### 8.5 Multi-sender directory and subscription discovery

Build a profile/directory that maps users/rooms/services to sender keys, then use a
`SubscriptionManager` like the one above to open one receiver per key. The package intentionally
does not provide identity, accounts, or key discovery.

### 8.6 Digests and rate limiting

An app module can batch/coalesce events before calling `send()` (for example, one `digest.ready`
notification instead of 50 individual events), or enforce per-type throttling. Only the sender
key holder can append, so the sender controls volume.

### 8.7 Notification history/archival and epochs

The sender log is append-only; deleting blocks from the middle is not what Hypercore is for.
For retention, archive old events in app storage and optionally start a new sender core/key for
a new epoch and tell receivers to subscribe to the new key.

### 8.8 Read state beyond one device

Read state is local per receiver device. If you need cross-device read sync or read receipts,
build a separate authenticated app protocol/event stream for that; the package does not send
read state to the sender.

### 8.9 Domain event handling

Use types not only for UI but for application logic: update a local subscription store, append
to a chat log, trigger a sync, refresh a cached job status, etc. Example handler:

```js
receiver.on('notification', (n) => {
  if (n.type === 'subscription.updated') {
    appStore.updateSubscription(n.data.subscriptionId, n.data.status)
  } else if (n.type === 'chat.message') {
    chatStore.appendMessage(n.data.conversationId, n.data.messageId)
  }
})
```

### 8.10 Delivery dashboards and diagnostics

Listen for `'warning'` events to surface skipped malformed/unsupported blocks in diagnostics, and
log `send()` failures with their `.code`. Remember catch-up availability depends on an online
copy holder.

---

## 9. Why developers use Hypernotification in P2P apps

### Reasons to use it

- **No notification backend required** — no app server, push token service, or hosted message
  queue for notification delivery; peers connect via Hyperswarm and replicate Hypercore blocks.
- **Direct verification** — notifications live in a signed append-only Hypercore; receivers open
  it read-only and rely on Hypercore signature verification.
- **Offline catch-up** — opened receivers replay blocks they missed when the sender or another
  peer with a copy is online; no custom retry protocol required.
- **Multiple receivers and peer re-seeding** — receivers join as server + client, so one receiver
  can help a late receiver catch up.
- **Local read/unread state and inbox APIs** — ready-made `markAsRead`, `unreadCount`, and `list`
  remove boilerplate for notification centers and badges.
- **Typed events and filtering** — one feed can carry many app events (`chat.message`,
  `subscription.created`, `job.failed`), and receivers can opt into only relevant types.
- **Small reliable envelope** — strict v1 schema, stable IDs/time, size limits, and validation
  protect UI and storage from malformed remote data.
- **CommonJS + Node/Bare/Electron** — works in terminal tooling and Pear/Electron P2P desktop
  apps without a different API.
- **Few dependencies and small API** — Hyperswarm, Corestore, Hypercore, `bare-events`, `b4a`.

### Tradeoffs to know before choosing it

- **Single writer per core** — if every peer must publish into one shared feed, you need a
  designated writer/proxy or separate sender keys per peer.
- **Plaintext to key holders** — anyone with the sender key can read notifications; add
  encryption yourself for secrets.
- **Availability** — catch-up and live delivery require the sender or a copy-holding peer to be
  online; there is no central store guaranteeing 24/7 delivery.
- **No built-in user identity/accounts** — keys are the subscription identity; your app must
  manage contacts/subscription discovery.
- **No read receipts or cross-device read sync** — read state is local by design.
- **Small payload limit** — notifications are envelopes (type/title/body/small JSON data), not
  file transfer or large object sync; store an ID and use your main data protocol.
- **DHT/network participation** — normal Hyperswarm/DHT behavior exposes peer metadata; use a
  private/test DHT for controlled networks.

Use it when you want an **event/notification feed inside a P2P app** without operating a central
push server. Do not use it alone when you need guaranteed delivery while all peers are offline,
confidential broadcast without extra encryption, or a multi-writer collaborative database (use
a protocol/database suited to that and use `hypernotification` for alerts/events alongside it).

---

## 10. Integration checklist

- [ ] Decide producer model: one app sender key, per-peer sender keys, or per-topic keys.
- [ ] Define event `type` names and per-type `data` shape; document them in your app.
- [ ] Route all app notification-worthy events through one `NotificationService.publish()`.
- [ ] Keep `data` small (≤ 2048 bytes JSON) and put large content behind an ID/reference.
- [ ] Validate input catches `INVALID_NOTIFICATION` without crashing event sources.
- [ ] Create receiver(s) with the sender key and desired `types`; attach handlers before
      `listen()`.
- [ ] Map types/priority to UI: inbox, toast, desktop popup, unread badge, sound.
- [ ] Use `markAsRead`, `unreadCount`, and `list` for inbox/read UI.
- [ ] Handle `'warning'` events for bad remote blocks.
- [ ] Use one storage directory per sender subscription; close receivers to unsubscribe.
- [ ] Keep sender (or a copy-holding peer) online for live delivery/catch-up.
- [ ] Test with two terminals or the local testnet before shipping; document catch-up
      availability to users.
- [ ] Add app-side encryption if notification payloads are sensitive.
