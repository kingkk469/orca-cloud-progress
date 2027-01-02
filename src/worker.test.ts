import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createActivator, defaultResolveChatOwnerBot } from './worker'

test('worker persists markReviewed, switches terminals/workspaces, and sends revision feedback', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-cloud-progress-test-'))
  try {
    const prodRoot = path.join(tmpRoot, 'outputs')
    const stateDir = path.join(prodRoot, 'state')
    const delivDir = path.join(prodRoot, 'video-demo')
    await mkdir(stateDir, { recursive: true })
    await mkdir(delivDir, { recursive: true })
    const mp4Path = path.join(delivDir, 'result.mp4')
    await writeFile(mp4Path, 'mp4-bytes')

    const jobsPath = path.join(stateDir, 'jobs.json')
    const returnedAt = new Date(Date.now() - 60000).toISOString()
    await writeFile(
      jobsPath,
      JSON.stringify({
        version: 2,
        jobs: {
          '20260412-sample-v3': {
            route: {
              title: '测试成片待审',
              mode: 'video',
              bot: 'project',
              chat: 'demo-session-uuid-001',
              project: delivDir
            },
            stage: '已回传',
            sent: new Date(Date.now() - 360000).toISOString(),
            returned: returnedAt,
            project_delivery: delivDir,
            hashes: { 'result.mp4': 'abc' }
          }
        }
      }),
      'utf8'
    )

    const cliCalls: string[][] = []
    const host = mockHost({
      settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
      results: {
        'statusBar.update': { ok: true },
        'workspace.open': { opened: true },
        'workspace.list': { workspaces: [], truncated: false }
      }
    })

    const worker = await mountWorker(
      {
        default: createActivator({
          jobsPath,
          allowedRoot: prodRoot,
          enableWatcher: false,
          fetchBoard: async () => {
            throw new Error('offline')
          },
          runOrcaCli: async (args) => {
            cliCalls.push(args)
            if (args[0] === 'agent' && args[1] === 'show') {
              return { ok: true, result: { places: [{ worktreeId: 'ws-video', workspace: '视频车间', title: '剪辑窗' }] } }
            }
            return { ok: true, result: {} }
          }
        })
      },
      { host }
    )

    const s1 = await worker.request('bridge.snapshot')
    assert.equal(s1.counts.pending_review, 1)
    assert.equal(s1.counts.completed, 0)

    const r1 = await worker.request('bridge.markReviewed', {
      job: '20260412-sample-v3',
      reviewToken: s1.cards[0].reviewToken
    })
    assert.equal(r1.ok, true)
    const s2 = await worker.request('bridge.snapshot')
    assert.equal(s2.counts.pending_review, 0)
    assert.equal(s2.counts.completed, 1)

    await worker.request('bridge.reopenReview', { job: '20260412-sample-v3' })
    const s3 = await worker.request('bridge.snapshot')
    assert.equal(s3.counts.pending_review, 1)

    const termJump = await worker.request('bridge.jumpToOrigin', {
      job: 'j-term',
      originBot: 'project',
      originChat: 'term_demo123'
    })
    assert.equal(termJump.ok, true)
    assert.ok(cliCalls.some((c) => c[0] === 'terminal' && c[1] === 'switch'))

    const fb = await worker.request('bridge.sendFeedback', {
      job: '20260412-sample-v3',
      title: '测试成片待审',
      originChat: 'demo-session-uuid-001',
      text: '前3秒字幕调大一点'
    })
    assert.equal(fb.ok, true)
    assert.ok(cliCalls.some((c) => c[0] === 'agent' && c[1] === 'send'))

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('merges same-project versions into one card and keeps at most 3 explained key files', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-cloud-progress-merge-'))
  try {
    const prodRoot = path.join(tmpRoot, 'outputs')
    const stateDir = path.join(prodRoot, 'state')
    const projDir = path.join(prodRoot, '20260412-product-launch-video')
    const v3Dir = path.join(projDir, 'deliveries', '20260412-launch-sample16s-v3')
    await mkdir(stateDir, { recursive: true })
    await mkdir(v3Dir, { recursive: true })

    const jobsPath = path.join(stateDir, 'jobs.json')
    const now = Date.now()
    await writeFile(
      jobsPath,
      JSON.stringify({
        version: 2,
        jobs: {
          '20260412-launch-sample16s-v3': {
            route: {
              title: '新品发布 16 秒首样 v3',
              mode: 'video',
              bot: 'project',
              project: projDir
            },
            stage: '已回传',
            sent: new Date(now - 3600000).toISOString(),
            returned: new Date(now - 1800000).toISOString(),
            project_delivery: v3Dir,
            checks: { 视频: [{ width: 1080, height: 1920, seconds: 15.2 }] },
            hashes: {
              'launch-sample-v3-Main.mp4': 'a',
              'result.mp4': 'a',
              'keyframes_12.jpg': 'b',
              'keyframes_12.agent.jpg': 'b2',
              'DELIVERY.md': 'c',
              'render.log': 'd',
              'verify_report.json': 'e',
              SHA256SUMS: 'f'
            }
          },
          '20260412-launch-full-v1': {
            route: {
              title: '新品发布 2 分钟正式全片',
              mode: 'video',
              bot: 'project',
              project: projDir
            },
            stage: '待回件',
            sent: new Date(now - 300000).toISOString()
          }
        }
      }),
      'utf8'
    )

    const host = mockHost({
      settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
      results: { 'statusBar.update': { ok: true } }
    })
    const worker = await mountWorker(
      {
        default: createActivator({
          jobsPath,
          allowedRoot: prodRoot,
          enableWatcher: false,
          fetchBoard: async () => {
            throw new Error('offline')
          }
        })
      },
      { host }
    )

    const snap = await worker.request('bridge.snapshot')
    assert.equal(snap.cards.length, 1)
    const card = snap.cards[0]
    assert.equal(card.title, 'product-launch-video')
    assert.equal(card.versionCount, 2)
    assert.equal(card.versions.length, 2)
    assert.equal(card.files.length, 3)
    assert.deepEqual(
      card.files.map((f) => f.label),
      ['首样视频成片', '分镜画面总览图', '云端交付说明']
    )
    assert.ok(card.files[0].desc.includes('1080×1920'))
    assert.ok(card.filesSourceLabel.includes('16 秒首样 v3'))
    await worker.deactivate()
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('opens HTML/MP4 deliverables inside Orca browser tabs instead of external OS apps', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-cloud-progress-in-orca-'))
  try {
    const prodRoot = path.join(tmpRoot, 'outputs')
    const articleDir = path.join(prodRoot, 'article-demo')
    await mkdir(articleDir, { recursive: true })
    const htmlPath = path.join(articleDir, 'preview.html')
    const mp4Path = path.join(articleDir, 'video.mp4')
    await writeFile(htmlPath, '<h1>Hello</h1>', 'utf8')
    await writeFile(mp4Path, 'mp4-bytes')

    const cliCalls: string[][] = []
    const osOpens: string[] = []
    const host = mockHost({
      settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
      results: { 'statusBar.update': { ok: true } }
    })

    const worker = await mountWorker(
      {
        default: createActivator({
          apiUrl: 'http://127.0.0.1:7790/api/board',
          allowedRoot: prodRoot,
          enableWatcher: false,
          fetchBoard: async () => ({
            ok: true,
            service: '本机实时在线',
            counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
            cards: []
          }),
          openInOs: async (p) => {
            osOpens.push(p)
          },
          runOrcaCli: async (args) => {
            cliCalls.push(args)
            if (args[0] === 'tab' && args[1] === 'list') {
              return { ok: true, result: { tabs: [] } }
            }
            return { ok: true, result: {} }
          }
        })
      },
      { host }
    )

    await worker.request('bridge.snapshot')

    const rHtml = await worker.request('bridge.openPath', {
      path: htmlPath,
      kind: 'file',
      label: '完整排版预览页'
    })
    assert.equal(rHtml.ok, true)
    assert.ok(rHtml.message.includes('Orca 标签页'))
    assert.ok(
      cliCalls.some(
        (c) => c[0] === 'tab' && c[1] === 'create' && c.includes('http://127.0.0.1:7790/preview/article-demo/preview.html')
      )
    )

    const rMp4 = await worker.request('bridge.openPath', {
      path: mp4Path,
      kind: 'file',
      label: '视频成片'
    })
    assert.equal(rMp4.ok, true)
    assert.ok(
      cliCalls.some((c) => c[0] === 'tab' && c[1] === 'create' && c.some((a) => a.includes('/view?p=article-demo%2Fvideo.mp4')))
    )

    assert.deepEqual(osOpens, [])

    const rDir = await worker.request('bridge.openPath', { path: articleDir, kind: 'dir' })
    assert.equal(rDir.ok, true)
    assert.equal(osOpens.length, 1)

    await worker.deactivate()
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('openNoticeTarget resolves missing owner bot for automation chat via bot list + bot chats', async () => {
  const cliCalls: string[][] = []
  const host = mockHost({
    settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.open': { opened: true }
    }
  })

  const worker = await mountWorker(
    {
      default: createActivator({
        enableWatcher: false,
        enableNoticesCli: false,
        fetchBoard: async () => ({
          ok: true,
          service: '本机实时在线',
          counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
          cards: []
        }),
        runOrcaCli: async (args) => {
          cliCalls.push(args)
          if (args[0] === 'bot' && args[1] === 'list') {
            return {
              ok: true,
              result: {
                bots: [
                  { id: 'bot-1', name: 'Bot-1', agent: 'dsh' },
                  { id: 'bot-2', name: 'Bot-2', agent: 'dsh' }
                ]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'chats' && args.includes('--all')) {
            const botIdx = args.indexOf('--bot')
            const botName = botIdx >= 0 ? args[botIdx + 1] : ''
            const chats: unknown[] = botName === 'Bot-2'
              ? [{ id: 'auto-chat-1', title: '定时任务 run 1', home: false }]
              : []
            return { ok: true, result: { bot: botName, chats } }
          }
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
            return { ok: true, result: {} }
          }
          if (args[0] === 'agent' && args[1] === 'show') {
            return { ok: true, result: { orcaSessionId: args[2], kind: 'chat', places: [] } }
          }
          return { ok: true, result: {} }
        }
      })
    },
    { host }
  )

  const res = await worker.request('bridge.openNoticeTarget', {
    id: 'auto:run-1:dispatch_failed',
    chatId: 'auto-chat-1',
    workspaceId: 'folder:00000000-0000-0000-0000-000000000001',
    workspaceName: 'Bot-2'
  })
  assert.equal(res.ok, true)
  assert.ok(
    cliCalls.some(
      (c) => c[0] === 'bot' && c[1] === 'chats' && c[2] === 'open' && c.includes('--chat=auto-chat-1') && c.includes('--bot=Bot-2')
    ),
    'expected resolved owner bot "Bot-2" to be used for bot chats open'
  )
  await worker.deactivate()
})

test('openNoticeTarget returns readable inline error when owner bot resolution fails', async () => {
  const host = mockHost({
    settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
    results: {
      'statusBar.update': { ok: true },
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.open': { opened: true }
    }
  })

  const worker = await mountWorker(
    {
      default: createActivator({
          enableWatcher: false,
          enableNoticesCli: false,
          fetchBoard: async () => ({
            ok: true,
            service: '本机实时在线',
            counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
            cards: []
          }),
          runOrcaCli: async (args) => {
            if (args[0] === 'bot' && args[1] === 'list') {
              throw new Error('orca CLI failed: bot list unavailable')
            }
            if (args[0] === 'agent' && args[1] === 'show') {
              return { ok: true, result: { orcaSessionId: 'auto-chat-1', kind: 'chat', places: [] } }
            }
            return { ok: true, result: {} }
          }
        })
    },
    { host }
  )

  const res = await worker.request('bridge.openNoticeTarget', {
    id: 'auto:run-1:dispatch_failed',
    chatId: 'auto-chat-1',
    workspaceName: 'Bot-2'
  })
  assert.equal(res.ok, false)
  assert.ok(/这条提醒打不开/.test(res.message), 'error message should open with a plain-language reason')
  assert.ok(/owner bot/.test(res.message), 'error message should name the owner-bot cause')
  assert.ok(/auto-chat-1/.test(res.message), 'error message should include the chat id')
  await worker.deactivate()
})

test('openNoticeTarget works when orca CLI lives only inside the app bundle (GUI PATH misses it)', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-cloud-progress-bundle-'))
  try {
    // 伪 .app bundle：worker 跑在 Helper 深路径，CLI 只存在于 Contents/Resources/bin
    const binDir = path.join(tmpRoot, 'Fake.app', 'Contents', 'Resources', 'bin')
    await mkdir(binDir, { recursive: true })
    const cliLog = path.join(tmpRoot, 'cli-args.log')
    const fakeCli = path.join(binDir, 'fakeorca')
    await writeFile(
      fakeCli,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> '${cliLog}'`,
        'if [ "$1" = "bot" ] && [ "$2" = "list" ]; then',
        `  echo '{"ok":true,"result":{"bots":[{"id":"b-chief","name":"Chief","agent":"dsh"}]}}'`,
        'elif [ "$1" = "bot" ] && [ "$2" = "chats" ] && [ "$3" = "--all" ]; then',
        `  echo '{"ok":true,"result":{"bot":"Chief","chats":[{"id":"bundle-chat-1"}]}}'`,
        'else',
        `  echo '{"ok":true,"result":{}}'`,
        'fi',
        ''
      ].join('\n'),
      'utf8'
    )
    await chmod(fakeCli, 0o755)

    const host = mockHost({
      settings: { showCompleted: true, notifyOnReady: false, demoMode: false },
      results: {
        'statusBar.update': { ok: true },
        'workspace.list': { workspaces: [], truncated: false },
        'workspace.open': { opened: true }
      }
    })
    const worker = await mountWorker(
      {
        default: createActivator({
          enableWatcher: false,
          enableNoticesCli: false,
          fetchBoard: async () => ({
            ok: true,
            service: '本机实时在线',
            counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
            cards: []
          }),
          orcaBin: 'fakeorca',
          execPath: path.join(
            tmpRoot,
            'Fake.app',
            'Contents',
            'Frameworks',
            'Orca Helper.app',
            'Contents',
            'MacOS',
            'orca-helper'
          )
        })
      },
      { host }
    )

    const res = await worker.request('bridge.openNoticeTarget', {
      id: 'auto:run-9:dispatch_failed',
      chatId: 'bundle-chat-1'
    })
    assert.equal(res.ok, true, `expected jump to succeed via bundle-resolved CLI, got: ${res.message}`)

    const calls = (await readFile(cliLog, 'utf8')).trim().split('\n')
    assert.ok(
      calls.some(
        (line) =>
          line.startsWith('bot chats open') &&
          line.includes('--chat=bundle-chat-1') &&
          line.includes('--bot=Chief')
      ),
      `expected bot chats open with resolved owner bot, got:\n${calls.join('\n')}`
    )
    await worker.deactivate()
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('defaultResolveChatOwnerBot finds owner by scanning bot list and bot chats', async () => {
  const cliCalls: string[][] = []
  const runOrcaCli: any = async (args: string[]) => {
    cliCalls.push(args)
    if (args[0] === 'bot' && args[1] === 'list') {
      return {
        ok: true,
        result: {
          bots: [
            { id: 'bot-1', name: 'Bot-1', agent: 'dsh' },
            { id: 'bot-2', name: 'Bot-2', agent: 'dsh' }
          ]
        }
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const botIdx = args.indexOf('--bot')
      const botName = botIdx >= 0 ? args[botIdx + 1] : ''
      const chats = botName === 'Bot-2'
        ? [{ id: 'auto-chat-1' }, { id: 'other-chat' }]
        : [{ id: 'other-chat' }]
      return { ok: true, result: { bot: botName, chats } }
    }
    return { ok: true, result: {} }
  }

  const owner = await defaultResolveChatOwnerBot(runOrcaCli, 'auto-chat-1')
  assert.equal(owner, 'Bot-2')
  assert.equal(cliCalls.filter((c) => c[0] === 'bot' && c[1] === 'chats').length, 2)
})

test('defaultResolveChatOwnerBot returns null when bot list fails', async () => {
  const runOrcaCli: any = async (args: string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') {
      throw new Error('bot list unavailable')
    }
    return { ok: true, result: {} }
  }
  const owner = await defaultResolveChatOwnerBot(runOrcaCli, 'auto-chat-1')
  assert.equal(owner, null)
})

