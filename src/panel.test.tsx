import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { BoardSnapshot } from './protocol'

const SAMPLE_SNAPSHOT: BoardSnapshot = {
  source: 'api',
  serviceLabel: '本机实时在线',
  online: true,
  updatedAt: '2026-04-12T10:20:00+08:00',
  cadenceLabel: '每 15 秒同步',
  showCompleted: true,
  counts: { pending_review: 1, action_needed: 0, running: 0, completed: 0 },
  cards: [
    {
      job: 'demo-job-review',
      title: '新品发布竖屏首样 v3',
      subtitle: '1080×1920 15.2秒 · 体检全绿 · 已拉回待审核',
      group: 'pending_review',
      stage: '已回传',
      stageText: '已自动拉回本地并通过校验',
      liveStep: 4,
      liveKey: 'ready_review',
      liveLabel: '已出片待审核',
      liveDetail: '已自动拉回本地并通过校验',
      liveSince: '2026-04-12T10:02:00+08:00',
      livePulse: false,
      waitOverdue: false,
      refHint: '',
      steps: [
        { id: 'send', label: '发件与门铃触发', state: 'done' },
        { id: 'review', label: '人工验收成片', state: 'active' }
      ],
      files: [
        {
          name: 'sample-Main.mp4',
          label: '首样视频成片',
          desc: '竖屏 1080×1920 · 15.2秒，点一下直接播放审看',
          ext: 'MP4',
          path: '/tmp/demo/sample-Main.mp4',
          sizeKb: 16420,
          isImage: false
        }
      ],
      filesSourceLabel: '',
      versionCount: 2,
      versions: [
        {
          job: 'demo-job-review',
          title: '新品发布竖屏首样 v3',
          group: 'pending_review',
          liveLabel: '已出片待审核',
          timeText: '完成 今天 10:02',
          hasFiles: true,
          primaryFile: '/tmp/demo/sample-Main.mp4',
          primaryLabel: '打开成片',
          openDir: '/tmp/demo',
          isCurrent: true
        },
        {
          job: 'demo-job-old',
          title: '新品发布竖屏首样 v2',
          group: 'completed',
          liveLabel: '已完成归档',
          timeText: '完成 昨天 22:10',
          hasFiles: false,
          primaryFile: null,
          primaryLabel: '',
          openDir: '/tmp/demo',
          isCurrent: false
        }
      ],
      mode: 'video',
      modeLabel: '视频',
      origin: '视频车间',
      originBot: 'project',
      originChat: 'demo-chat-id',
      projectDir: '/tmp/demo',
      sent: '2026-04-12T09:36:00+08:00',
      returned: '2026-04-12T10:02:00+08:00',
      ageBadge: '今天 10:02',
      timeText: '完成 今天 10:02',
      issueText: '',
      rawFailure: '',
      checksBrief: '1080×1920 15.2秒',
      openDir: '/tmp/demo',
      primaryFile: '/tmp/demo/sample-Main.mp4',
      primaryLabel: '打开成片',
      cloudSession: null,
      renderUrl: null,
      actionsUrl: null,
      canRetry: false,
      canJump: true,
      canSendFeedback: true,
      reviewed: false,
      reviewToken: '2026-04-12T10:02:00+08:00',
      sortTs: 100
    }
  ]
}

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

test('supports markReviewed without upload, jump to origin, and optional feedback send', async () => {
  const marked: string[] = []
  const jumped: string[] = []

  const host = mockHost({
    requests: {
      'bridge.snapshot': () => SAMPLE_SNAPSHOT,
      'bridge.markReviewed': (input: { job: string }) => {
        marked.push(input.job)
        return { ok: true, message: '已确认审完并归档' }
      },
      'bridge.jumpToOrigin': (input: { job: string }) => {
        jumped.push(input.job)
        return { ok: true, message: '已切到项目：视频车间' }
      }
    }
  })

  view = await mount(panel, { host })
  await view.press({ text: /新品发布竖屏首样 v3/ })

  await view.press({ text: '跳到原项目/对话' })
  assert.deepEqual(jumped, ['demo-job-review'])

  await view.press({ text: '满意·确认已审' })
  assert.deepEqual(marked, ['demo-job-review'])

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('renders Orca notices section with expand, jump, mark-read, optimistic dismiss, and clear', async () => {
  const markedRead: number[] = []
  const dismissed: string[] = []
  const cleared: number[] = []
  const openedTargets: string[] = []
  const snapWithNotices: BoardSnapshot = {
    ...SAMPLE_SNAPSHOT,
    notices: {
      unreadCount: 1,
      readAt: 0,
      updatedAt: '2026-12-25T09:00:00+08:00',
      items: [
        {
          id: 'inbox:n1',
          source: 'inbox',
          kind: 'reminder',
          sourceLabel: 'Orca 提醒',
          title: '事项 #12 更新：今日发布清单待确认',
          detail: '简短摘要',
          body: '完整的提醒正文：包含第 1 项与第 2 项具体待办。',
          at: 1_798_160_000_000,
          unread: true,
          workspaceId: 'ws-video',
          workspaceName: 'video-demo'
        }
      ]
    }
  }
  const host = mockHost({
    requests: {
      'bridge.snapshot': () => snapWithNotices,
      'bridge.markNoticesRead': (input?: { at?: number }) => {
        markedRead.push(input?.at ?? 0)
        return { ok: true, message: '已全部标为已读' }
      },
      'bridge.dismissNotice': (input: { id: string }) => {
        dismissed.push(input.id)
        return { ok: true, message: '已消掉这条提醒' }
      },
      'bridge.clearNotices': (input?: { at?: number }) => {
        cleared.push(input?.at ?? 0)
        return { ok: true, message: '已清空当前提醒' }
      },
      'bridge.openNoticeTarget': (input: { id: string }) => {
        openedTargets.push(input.id)
        return { ok: true, message: '已打开工作区：video-demo' }
      }
    }
  })

  view = await mount(panel, { host })
  await view.press({ text: '展开全文' })
  await view.press({ text: '去查看' })
  await view.press({ text: '全部已读' })
  await view.press({ label: '消掉这条提醒' })

  assert.deepEqual(openedTargets, ['inbox:n1'])
  assert.deepEqual(dismissed, ['inbox:n1'])
  assert.equal(markedRead.length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
  view = await mount(panel, { host })
  await view.press({ text: '清空' })
  assert.equal(cleared.length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})
