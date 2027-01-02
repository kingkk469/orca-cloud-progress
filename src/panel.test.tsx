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

test('renders inline open-failure message on the automation entry that could not be opened', async () => {
  const snapWithNotices: BoardSnapshot = {
    ...SAMPLE_SNAPSHOT,
    notices: {
      unreadCount: 1,
      readAt: 0,
      updatedAt: '2026-12-25T09:00:00+08:00',
      items: [
        {
          id: 'auto:run-1:dispatch_failed',
          source: 'automation',
          kind: 'automation',
          sourceLabel: '定时提醒',
          title: '定时任务 run 1（执行失败）',
          detail: '执行失败：timeout',
          at: 1_798_160_000_000,
          unread: true,
          workspaceId: 'folder:00000000-0000-0000-0000-000000000001',
          workspaceName: 'Bot-2',
          chatId: 'some-automation-chat-1'
        },
        {
          id: 'auto:run-2:completed',
          source: 'automation',
          kind: 'automation',
          sourceLabel: '定时提醒',
          title: '定时任务 run 2（已完成）',
          detail: '已完成 · 工作区：Bot-1',
          at: 1_798_160_001_000,
          unread: false,
          workspaceId: 'ws-bot-1',
          workspaceName: 'Bot-1',
          chatId: 'some-other-chat'
        }
      ]
    }
  }
  const host = mockHost({
    requests: {
      'bridge.snapshot': () => snapWithNotices,
      'bridge.openNoticeTarget': (input: { id: string }) => {
        if (input.id === 'auto:run-1:dispatch_failed') {
          return {
            ok: false,
            message: '未找到该 chat 的 owner bot；workspace "Bot-2" 不在当前打开列表中，无法打开聊天窗口'
          }
        }
        return { ok: true, message: '已打开' }
      }
    }
  })

  view = await mount(panel, { host })
  // 点第一条（run-1，失败）的「去查看」按钮；find({text}) 会命中所有含该词的按钮，
  // 需取属于 auto:run-1 条目（第一个）的那个
  const openButtons = view.findAll({ text: '去查看' })
  assert.equal(openButtons.length, 2, 'two entries, each with a 去查看 button')
  await view.press(openButtons[0])
  await view.settled()

  // 条目内部应出现 inline 错误文本（通过 find 验证该文本已渲染在面板树中）
  const inline = view.find({ text: /去查看失败/ })
  assert.ok(inline, 'expected inline "去查看失败" text on the failed entry')
  assert.ok(/owner bot/.test(inline.text), `inline error should carry the reason, got: ${inline.text}`)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('去查看 shows busy state and disables itself while the jump request is in flight', async () => {
  let releaseGate!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  const snapWithBusyNotice: BoardSnapshot = {
    ...SAMPLE_SNAPSHOT,
    notices: {
      unreadCount: 1,
      readAt: 0,
      updatedAt: '2026-12-25T09:00:00+08:00',
      items: [
        {
          id: 'inbox:busy-1',
          source: 'inbox',
          kind: 'reminder',
          sourceLabel: 'Orca 提醒',
          title: '事项 #7 需要去看一眼',
          detail: '简短摘要',
          body: '',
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
      'bridge.snapshot': () => snapWithBusyNotice,
      'bridge.openNoticeTarget': async () => {
        await gate
        return { ok: true, message: '已跳转到对话：video-demo' }
      }
    }
  })
  view = await mount(panel, { host })

  const pressPromise = view.press({ text: '去查看' })
  // 轮询等 busy 文案出现（deadline 2s），慢 CI 上固定 sleep 可能假失败
  let busyBtn = view.find({ text: '跳转中…' })
  for (let waited = 0; !busyBtn && waited < 2000; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    busyBtn = view.find({ text: '跳转中…' })
  }
  assert.ok(busyBtn, 'expected the jump button to render busy text while the request is in flight')
  assert.equal(busyBtn.disabled, true, 'expected the jump button to be disabled while busy')

  releaseGate()
  await pressPromise
  const idleBtn = view.find({ text: '去查看' })
  assert.ok(idleBtn, 'expected the jump button to return to its idle label after the request settles')
  assert.equal(idleBtn.disabled, false, 'expected the jump button to be enabled again after the request settles')
  assert.deepEqual(view.errors, [])
})
