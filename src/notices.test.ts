import path from 'node:path'
import os from 'node:os'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildNoticeFeed,
  detectWorkspaceNotices,
  emptyNoticeStore,
  normalizeAutomationNotices,
  normalizeInboxNotices
} from './notices'
import { createActivator } from './worker'

test('detectWorkspaceNotices records only permission/unread on first boot, then transitions and auto-clears', () => {
  const now = 1_798_160_000_000
  const first = detectWorkspaceNotices(
    [
      { id: 'w1', name: 'video-demo', hostId: 'local', status: { state: 'inactive', unread: false, lastActivityAt: now - 5000 } },
      { id: 'w2', name: 'docs-demo', hostId: 'local', status: { state: 'permission', unread: true, lastActivityAt: now - 1000 } },
      { id: 'w3', name: 'app-demo', hostId: 'local', status: { state: 'working', unread: false, lastActivityAt: now - 2000 } }
    ],
    emptyNoticeStore(),
    now
  )
  assert.equal(first.changed, true)
  assert.equal(first.nextState.events.length, 1)
  assert.equal(first.nextState.events[0].workspaceId, 'w2')
  assert.equal(first.nextState.events[0].kind, 'attention')

  const second = detectWorkspaceNotices(
    [
      { id: 'w1', name: 'video-demo', hostId: 'local', status: { state: 'inactive', unread: true, lastActivityAt: now + 1000 } },
      { id: 'w2', name: 'docs-demo', hostId: 'local', status: { state: 'working', unread: false, lastActivityAt: now + 1000 } },
      { id: 'w3', name: 'app-demo', hostId: 'local', status: { state: 'done', unread: false, lastActivityAt: now + 1000 } }
    ],
    first.nextState,
    now + 2000
  )
  assert.equal(second.changed, true)
  assert.equal(second.nextState.events.some((e) => e.id.includes('w2:perm')), false)
  assert.ok(second.nextState.events.some((e) => e.workspaceId === 'w1' && e.sourceLabel === '状态提醒'))
  assert.ok(second.nextState.events.some((e) => e.workspaceId === 'w3' && e.sourceLabel === '刚完成'))
})

test('normalizeInboxNotices prettifies orca:items and enforces allowedRoot for reportPath', () => {
  const allowedRoot = path.join(os.tmpdir(), 'orca-public-allowed')
  const safeReport = path.join(allowedRoot, 'demo', 'report.md')
  const badReport = path.join(os.tmpdir(), 'outside', 'secret.txt')
  const items = normalizeInboxNotices(
    [
      {
        id: 'msg_item_1',
        type: 'status',
        from_handle: 'orca:items',
        to_handle: 'orca_session_id:abc-123',
        subject: 'Your owner updated (item 12 "Daily checklist")',
        body: 'Your owner changed item 12 "Daily checklist":\n- item 12 "Daily checklist": approved',
        created_at: '2026-12-25T01:00:00Z'
      },
      {
        id: 'msg_w1',
        type: 'worker_done',
        from_handle: 'structworker_1',
        to_handle: 'run:r1',
        subject: 'Finished summary report',
        body: 'details',
        payload: JSON.stringify({ reportPath: safeReport }),
        created_at: '2026-12-25T01:05:00Z'
      },
      {
        id: 'msg_bad',
        type: 'worker_done',
        from_handle: 'structworker_2',
        to_handle: 'run:r1',
        subject: 'Blocked path test',
        body: 'details',
        payload: JSON.stringify({ reportPath: badReport }),
        created_at: '2026-12-25T01:06:00Z'
      }
    ],
    1_798_160_000_000,
    allowedRoot
  )
  assert.equal(items[0].sourceLabel, 'Orca 提醒')
  assert.equal(items[0].chatId, 'abc-123')
  assert.equal(items[1].reportPath, safeReport)
  assert.equal(items[2].reportPath, undefined)
})

test('normalizeAutomationNotices and buildNoticeFeed handle readAt, clearedAt, dismissedIds', () => {
  const auto = normalizeAutomationNotices(
    [
      {
        id: 'run-1',
        title: 'Daily notes run 6',
        status: 'completed',
        workspaceDisplayName: 'daily-notes',
        workspaceId: 'ws-daily',
        startedAt: 2000
      },
      {
        id: 'run-2',
        title: 'Morning check',
        status: 'failed',
        error: 'timeout',
        startedAt: 3000
      }
    ],
    4000
  )
  const feed = buildNoticeFeed([], auto, auto, 2500, 4000, undefined, { dismissedIds: ['auto:run-2:failed'] })
  assert.equal(feed.items.length, 1)
  assert.equal(feed.items[0].id, 'auto:run-1:completed')
  assert.equal(feed.unreadCount, 0)

  const cleared = buildNoticeFeed([], auto, [], 0, 4000, undefined, { clearedAt: 2500 })
  assert.equal(cleared.items.length, 1)
  assert.equal(cleared.items[0].id, 'auto:run-2:failed')
})

test('worker returns notices feed and handles instant dismiss, mark-read, clear, and target jump', async () => {
  const openedWorkspaces: string[] = []
  const host = mockHost({
    settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-perm',
            kind: 'folder',
            name: 'demo-ws',
            path: '/tmp/demo-ws',
            branch: null,
            hostId: 'local',
            status: { state: 'permission', unread: true, terminalCount: 1, lastActivityAt: 1000 }
          }
        ],
        truncated: false
      },
      'workspace.open': (params: { workspaceId: string }) => {
        openedWorkspaces.push(params.workspaceId)
        return { opened: true }
      }
    }
  })

  let cliCount = 0
  const worker = await mountWorker(
    {
      default: createActivator({
        enableWatcher: false,
        fetchBoard: async () => ({
          ok: true,
          service: '本机实时在线',
          counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
          cards: []
        }),
        runOrcaCli: async (args) => {
          cliCount += 1
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            return {
              ok: true,
              result: {
                messages: [
                  {
                    id: 'msg_1',
                    type: 'status',
                    from_handle: 'orca:items',
                    subject: 'Your owner updated (item 12 "Daily checklist")',
                    body: 'approved',
                    created_at: new Date(2000).toISOString()
                  }
                ]
              }
            }
          }
          if (args[0] === 'automations' && args[1] === 'runs') {
            return { ok: true, result: { runs: [] } }
          }
          return { ok: true, result: {} }
        }
      })
    },
    { host }
  )

  const snap1 = await worker.request('bridge.snapshot')
  assert.ok(snap1.notices)
  assert.equal(snap1.notices.items.length, 2)
  assert.equal(snap1.notices.unreadCount, 2)
  const cliAfterSnapshot = cliCount

  const jumpRes = await worker.request('bridge.openNoticeTarget', {
    id: snap1.notices.items[1].id,
    workspaceId: 'ws-perm',
    workspaceName: 'demo-ws'
  })
  assert.equal(jumpRes.ok, true)
  assert.deepEqual(openedWorkspaces, ['ws-perm'])

  // 标已读 / 单条消掉 / 清空 均不得额外触发 CLI 子进程
  await worker.request('bridge.markNoticesRead', { at: 5000 })
  await worker.request('bridge.dismissNotice', { id: 'inbox:msg_1' })
  await worker.request('bridge.clearNotices', { at: Date.now() + 10_000 })
  assert.equal(cliCount, cliAfterSnapshot)

  const snap2 = await worker.request('bridge.snapshot')
  assert.equal(snap2.notices?.items.length, 0)
  await worker.deactivate()
})
