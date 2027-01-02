import { execFile } from 'node:child_process'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { access, lstat, readFile, realpath } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { createDemoSnapshot } from './demo'
import { applyReviewState, normalizeFromApi, normalizeFromJobsJson, type ReviewRecord } from './normalize'
import {
  MAX_DISMISSED_IDS,
  NOTICES_STORAGE_KEY,
  buildNoticeFeed,
  detectWorkspaceNotices,
  normalizeAutomationNotices,
  normalizeInboxNotices,
  parseNoticeStore,
  type NoticeStoreState,
  type RawWorkspaceRow
} from './notices'
import type { ActionResult, BoardSnapshot, FeedbackInput, JumpOriginInput, OrcaNoticeFeed, OrcaNoticeItem } from './protocol'

export const DEFAULT_BOARD_API = 'http://127.0.0.1:7790/api/board'
export const STATUS_BAR_ID = 'cloud-progress-status'
const REVIEW_STORAGE_KEY = 'review.records.v1'

export interface WorkerDeps {
  apiUrl?: string
  jobsPath?: string
  allowedRoot?: string
  orcaBin?: string
  /** 覆盖 process.execPath（模拟 Orca Helper 深路径）供 CLI 二进制解析用 */
  execPath?: string
  fetchBoard?: (url: string, signal: AbortSignal) => Promise<Record<string, any>>
  openInOs?: (resolvedPath: string, kind: 'dir' | 'file') => Promise<void>
  runOrcaCli?: (args: string[]) => Promise<Record<string, any>>
  runRetryJob?: (job: string, apiUrl: string) => Promise<ActionResult>
  enableWatcher?: boolean
  pollIntervalMs?: number
  enableNoticesCli?: boolean
  noticesCacheMs?: number
  resolveChatOwnerBot?: (chatSessionId: string) => Promise<string | null>
}

const PROJECT_BOT_ALIASES = new Set(['', 'project', 'worktree', 'session', 'workspace', '项目区'])
const PREVIEWABLE_EXTS = new Set([
  '.html',
  '.htm',
  '.mp4',
  '.webm',
  '.mov',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.md',
  '.txt',
  '.pdf'
])

function normalizeChatId(raw: string): string {
  const s = String(raw || '').trim()
  if (s.startsWith('orca_session_id:')) return s.slice('orca_session_id:'.length).trim()
  if (s.startsWith('chat:')) return s.slice('chat:'.length).trim()
  return s
}

async function defaultFetchBoard(url: string, signal: AbortSignal): Promise<Record<string, any>> {
  const parsed = new URL(url)
  return await new Promise<Record<string, any>>((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: { Host: parsed.host, Accept: 'application/json' }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`HTTP ${res.statusCode ?? 0}`))
            return
          }
          try {
            resolve(JSON.parse(body) as Record<string, any>)
          } catch (err) {
            reject(err)
          }
        })
      }
    )
    const onAbort = () => req.destroy(new Error('timeout'))
    signal.addEventListener('abort', onAbort, { once: true })
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })
    req.on('close', () => {
      signal.removeEventListener('abort', onAbort)
    })
    req.end()
  })
}

async function defaultOpenInOs(resolvedPath: string, kind: 'dir' | 'file'): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve, reject) => {
      const cmd = kind === 'dir' ? 'explorer.exe' : 'cmd.exe'
      const args = kind === 'dir' ? [resolvedPath] : ['/c', 'start', '', resolvedPath]
      execFile(cmd, args, { windowsHide: true }, (err) => {
        if (err && kind === 'file') {
          reject(err)
          return
        }
        resolve()
      })
    })
    return
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
  await new Promise<void>((resolve, reject) => {
    execFile(opener, [resolvedPath], (err) => (err ? reject(err) : resolve()))
  })
}

async function defaultRunOrcaCli(orcaBin: string, args: string[]): Promise<Record<string, any>> {
  const cleanEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.toUpperCase().startsWith('ORCA_') && !k.toUpperCase().startsWith('CODEX_')) {
      cleanEnv[k] = v
    }
  }
  return await new Promise<Record<string, any>>((resolve, reject) => {
    execFile(
      orcaBin,
      [...args, '--environment', 'local', '--json'],
      { windowsHide: true, timeout: 20000, env: cleanEnv },
      (err, stdout, stderr) => {
        const text = String(stdout || stderr || '').trim()
        try {
          const parsed = JSON.parse(text) as Record<string, any>
          if (parsed && parsed.ok === true) {
            resolve(parsed)
            return
          }
          const msg = parsed?.error?.message || parsed?.error?.code || text || (err ? err.message : 'orca CLI failed')
          reject(new Error(String(msg)))
        } catch {
          reject(err ?? new Error(text || 'orca CLI returned invalid JSON'))
        }
      }
    )
  })
}

async function defaultRunRetryJob(job: string, apiUrl: string): Promise<ActionResult> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(job)) {
    return { ok: false, message: '任务标识格式无效' }
  }
  let parsed: URL
  try {
    parsed = new URL(apiUrl)
  } catch {
    return { ok: false, message: '未配置有效的本地服务地址，无法触发重做' }
  }
  const body = JSON.stringify({ job })
  return await new Promise<ActionResult>((resolve) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 80,
        path: '/api/retry',
        method: 'POST',
        headers: {
          Host: parsed.host,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          try {
            const json = JSON.parse(text) as Record<string, any>
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300 && json.ok !== false) {
              resolve({ ok: true, message: String(json.message || '已重新触发执行') })
              return
            }
            resolve({ ok: false, message: String(json.error || json.message || `HTTP ${res.statusCode ?? 0}`) })
          } catch {
            resolve({ ok: false, message: `本地服务未提供 /api/retry 接口（HTTP ${res.statusCode ?? 0}）` })
          }
        })
      }
    )
    req.setTimeout(10000, () => {
      req.destroy(new Error('timeout'))
    })
    req.on('error', (err) => {
      resolve({ ok: false, message: `重做请求失败：${err.message}` })
    })
    req.write(body)
    req.end()
  })
}

function encodePosixPathSegments(relPosix: string): string {
  return relPosix
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

export function buildLocalPreviewUrl(
  resolvedPath: string,
  allowedRoot: string,
  apiUrl: string,
  label?: string
): string | null {
  const ext = path.extname(resolvedPath).toLowerCase()
  if (!PREVIEWABLE_EXTS.has(ext)) return null
  const rel = path.relative(allowedRoot, resolvedPath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  const relPosix = rel.replace(/\\/g, '/')
  let origin = 'http://127.0.0.1:7790'
  try {
    origin = new URL(apiUrl).origin
  } catch {
    // keep default origin
  }
  if (ext === '.html' || ext === '.htm') {
    return `${origin}/preview/${encodePosixPathSegments(relPosix)}`
  }
  const titleQuery = label ? `&title=${encodeURIComponent(label)}` : ''
  return `${origin}/view?p=${encodeURIComponent(relPosix)}${titleQuery}`
}

function normalizeUrlForCompare(raw: string): string {
  try {
    return decodeURI(raw).replace(/\/+$/, '')
  } catch {
    return raw.replace(/\/+$/, '')
  }
}

async function resolveActiveWorktreeSelector(orca: OrcaWorkerApi): Promise<string> {
  try {
    const ctx = await orca.host.call('workspace.readContext', {})
    const wsId = typeof ctx?.workspaceId === 'string' ? ctx.workspaceId.trim() : ''
    if (wsId) {
      if (wsId.startsWith('folder:') || wsId.startsWith('id:') || wsId.startsWith('path:')) {
        return wsId
      }
      return `id:${wsId}`
    }
  } catch {
    // 回退到 active
  }
  return 'active'
}

async function openUrlInOrcaTab(
  orca: OrcaWorkerApi,
  url: string,
  cliRunner: (args: string[]) => Promise<Record<string, any>>
): Promise<boolean> {
  const selector = await resolveActiveWorktreeSelector(orca)
  const targetNorm = normalizeUrlForCompare(url)
  try {
    const listed = await cliRunner(['tab', 'list', '--worktree', selector])
    const tabs = Array.isArray(listed?.result?.tabs) ? listed.result.tabs : []
    const existing = tabs.find(
      (t: any) => typeof t?.url === 'string' && normalizeUrlForCompare(t.url) === targetNorm && t.browserPageId
    )
    if (existing?.browserPageId) {
      await cliRunner(['tab', 'switch', '--page', String(existing.browserPageId), '--worktree', selector, '--focus'])
      return true
    }
  } catch {
    // 列表查询失败时直接尝试创建标签页
  }

  try {
    await cliRunner(['tab', 'create', '--url', url, '--worktree', selector, '--focus'])
    return true
  } catch {
    if (selector !== 'active') {
      try {
        await cliRunner(['tab', 'create', '--url', url, '--worktree', 'active', '--focus'])
        return true
      } catch {
        // 继续尝试无 worktree 参数
      }
    }
    try {
      await cliRunner(['tab', 'create', '--url', url, '--focus'])
      return true
    } catch {
      return false
    }
  }
}

export async function validateAllowedPath(rawPath: string, allowedRoot: string): Promise<string> {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new Error('缺少有效路径')
  }
  const trimmed = rawPath.trim()
  if (trimmed.includes('\0')) {
    throw new Error('路径包含非法字符')
  }
  const rootReal = await realpath(allowedRoot)
  await access(trimmed)
  const stat = await lstat(trimmed)
  if (stat.isSymbolicLink()) {
    throw new Error('拒绝打开符号链接路径')
  }
  const targetReal = await realpath(trimmed)
  const rel = path.relative(rootReal, targetReal)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('仅允许打开白名单根目录内的文件与文件夹')
  }
  return targetReal
}

interface RuntimeConfig {
  apiUrl: string
  jobsPath: string
  allowedRoot: string
  showCompleted: boolean
  notifyOnReady: boolean
  demoMode: boolean
}

export async function loadRawSnapshot(
  cfg: Pick<RuntimeConfig, 'apiUrl' | 'jobsPath' | 'demoMode'>,
  deps: WorkerDeps = {}
): Promise<BoardSnapshot> {
  const fetcher = deps.fetchBoard ?? defaultFetchBoard

  if (cfg.apiUrl) {
    try {
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), 3000)
      try {
        const data = await fetcher(cfg.apiUrl, ac.signal)
        if (data && Array.isArray(data.cards)) {
          return normalizeFromApi(data)
        }
        if (data && data.jobs && typeof data.jobs === 'object') {
          const snap = normalizeFromJobsJson(data, Date.now(), '实时接口已连接')
          return { ...snap, source: 'api', online: true, serviceLabel: String(data.service || '本机实时在线') }
        }
      } finally {
        clearTimeout(timer)
      }
    } catch {
      // 降级读本地 jobs.json 或演示数据
    }
  }

  if (cfg.jobsPath) {
    try {
      const raw = await readFile(cfg.jobsPath, 'utf8')
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, any>
      return normalizeFromJobsJson(parsed, Date.now())
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        source: 'empty',
        serviceLabel: '未读取到任务状态',
        online: false,
        updatedAt: new Date().toISOString(),
        cadenceLabel: '请检查本地服务或 jobs.json 路径',
        showCompleted: true,
        counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
        cards: [],
        error: `无法连接 ${cfg.apiUrl}，且读取本地 jobs.json 失败：${msg}`
      }
    }
  }

  if (cfg.demoMode) {
    return createDemoSnapshot(Date.now())
  }

  return {
    source: 'empty',
    serviceLabel: '尚未连接本地服务',
    online: false,
    updatedAt: new Date().toISOString(),
    cadenceLabel: '请在插件设置中填写本地接口或 jobs.json 路径',
    showCompleted: true,
    counts: { pending_review: 0, action_needed: 0, running: 0, completed: 0 },
    cards: []
  }
}

function buildStatusBarPayload(snap: BoardSnapshot) {
  const { running, action_needed: action, pending_review: review } = snap.counts
  if (running > 0) {
    const extra = review > 0 ? ` · ${review} 待审` : action > 0 ? ` · ${action} 异常` : ''
    return {
      id: STATUS_BAR_ID,
      icon: 'activity' as const,
      tone: 'accent' as const,
      text: `云端 ${running} 进行中${extra}`,
      tooltip: `进行中 ${running}｜待审核 ${review}｜任务卡死，需要帮助 ${action}（点击或按 Ctrl+Alt+C 打开）`
    }
  }
  if (action > 0) {
    return {
      id: STATUS_BAR_ID,
      icon: 'warning' as const,
      tone: 'danger' as const,
      text: `云端 ${action} 卡住需帮助`,
      tooltip: `任务卡死，需要帮助 ${action}｜待审核 ${review}（点击或按 Ctrl+Alt+C 打开）`
    }
  }
  if (review > 0) {
    return {
      id: STATUS_BAR_ID,
      icon: 'check' as const,
      tone: 'success' as const,
      text: `云端 ${review} 待审核`,
      tooltip: `有 ${review} 个云端成品待你审看（点击或按 Ctrl+Alt+C 打开）`
    }
  }
  return {
    id: STATUS_BAR_ID,
    icon: 'cloud' as const,
    tone: 'neutral' as const,
    text: '云端空闲',
    tooltip: '云端通道正常（点击或按 Ctrl+Alt+C 打开）'
  }
}

async function jumpToOriginWorkspaceOrChat(
  orca: OrcaWorkerApi,
  input: JumpOriginInput,
  cliRunner: (args: string[]) => Promise<Record<string, any>>
): Promise<ActionResult> {
  const bot = String(input.originBot || '').trim()
  const chat = normalizeChatId(String(input.originChat || ''))
  const projectDir = String(input.projectDir || '').trim()

  if (bot && !PROJECT_BOT_ALIASES.has(bot.toLowerCase()) && chat) {
    try {
      await cliRunner(['bot', 'chats', 'open', `--chat=${chat}`, `--bot=${bot}`, '--focus'])
      return { ok: true, message: `已跳转到对话：${bot}` }
    } catch {
      // 回退至下面两级
    }
  }

  if (chat && /^term_[A-Za-z0-9_-]{3,128}$/.test(chat)) {
    try {
      await cliRunner(['terminal', 'switch', '--terminal', chat])
      return { ok: true, message: `已切换到原终端：${chat}` }
    } catch {
      // 回退到 agent show / workspace.open
    }
  }

  if (chat) {
    try {
      const info = await cliRunner(['agent', 'show', `orca_session_id:${chat}`])
      const places = Array.isArray(info?.result?.places) ? info.result.places : []
      const place = places[0]
      const worktreeId = typeof place?.worktreeId === 'string' ? place.worktreeId : ''
      const wsName = typeof place?.workspace === 'string' ? place.workspace : ''
      const title = typeof place?.title === 'string' ? place.title : ''
      if (place?.kind === 'terminal' && typeof place?.paneKey === 'string') {
        try {
          const tlist = await cliRunner(['terminal', 'list'])
          const terms = Array.isArray(tlist?.result?.terminals) ? tlist.result.terminals : []
          const hitTerm = terms.find((t: any) => t.tabId && t.leafId && `${t.tabId}:${t.leafId}` === place.paneKey && t.handle)
          if (hitTerm?.handle) {
            await cliRunner(['terminal', 'switch', '--terminal', String(hitTerm.handle)])
            return { ok: true, message: `已切换到终端：${title || wsName || hitTerm.handle}` }
          }
        } catch {
          // 继续走 workspace.open
        }
      }
      if (worktreeId) {
        await orca.host.call('workspace.open', { workspaceId: worktreeId })
        return {
          ok: true,
          message: title ? `已切到项目「${wsName || worktreeId}」（原对话：${title}）` : `已切到项目：${wsName || worktreeId}`
        }
      }
    } catch {
      // 回退到 workspace.list 匹配
    }
  }

  try {
    const listed = await orca.host.call('workspace.list', {})
    const workspaces = Array.isArray(listed?.workspaces) ? listed.workspaces : []
    const norm = (s: string) => s.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
    const targetNorm = norm(projectDir)

    let hit = workspaces.find((w) => {
      if (!targetNorm || !w.path) return false
      const wp = norm(w.path)
      return targetNorm === wp || targetNorm.startsWith(wp + '/')
    })

    if (!hit && bot && !PROJECT_BOT_ALIASES.has(bot.toLowerCase())) {
      hit = workspaces.find((w) => w.name === bot || w.project === bot)
    }

    if (hit) {
      await orca.host.call('workspace.open', { workspaceId: hit.id })
      return { ok: true, message: `已跳转到项目：${hit.name}` }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return { ok: false, message: `跳转失败：${reason}` }
  }

  return { ok: false, message: '未找到匹配的 Orca 项目或对话' }
}

let activeCleanup: (() => void) | null = null

export async function defaultResolveChatOwnerBot(
  cliRunner: (args: string[]) => Promise<Record<string, any>>,
  chatSessionId: string
): Promise<string | null> {
  const chatId = normalizeChatId(chatSessionId)
  if (!chatId) return null
  let botNames: string[] = []
  try {
    const list = await cliRunner(['bot', 'list', '--json'])
    const bots = Array.isArray(list?.result?.bots) ? (list.result.bots as any[]) : []
    botNames = bots
      .map((b) => (typeof b?.name === 'string' ? b.name.trim() : ''))
      .filter((n) => n.length > 0 && !PROJECT_BOT_ALIASES.has(n.toLowerCase()))
  } catch {
    return null
  }
  for (const botName of botNames) {
    try {
      const res = await cliRunner(['bot', 'chats', '--all', '--json', '--bot', botName])
      const chats = Array.isArray(res?.result?.chats) ? (res.result.chats as any[]) : []
      if (chats.some((c) => typeof c?.id === 'string' && c.id === chatId)) {
        return botName
      }
    } catch {
      // 继续查下一个 bot
    }
  }
  return null
}

/**
 * 把裸 CLI 名（'orca'）解析成真实可执行路径。GUI 从 Finder/Dock 启动时主进程
 * PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，不含 Orca.app 内的 bin 目录，插件
 * worker 继承该 PATH 会让所有 execFile('orca') ENOENT。这里从 worker 进程自身
 * 的可执行文件位置向上找各级祖先目录下的 Resources/bin/<name>（祖先命中优先于
 * 下面的 /Applications 兜底；若 ORCA_CLI_COMMAND 设了自定义裸名而某级祖先恰好
 * 存在同名义可执行文件，理论上会先命中祖先那份——接受该理论撞名面），再兜底
 * 用户与系统 /Applications 下的 Orca.app；带路径分隔符或绝对路径原样返回，
 * 全找不到维持现行为（按 PATH 裸名查找）。
 */
export function resolveOrcaBinPath(
  orcaBin: string,
  opts?: { execPath?: string; exists?: (p: string) => boolean }
): string {
  const exists = opts?.exists ?? ((p: string) => existsSync(p))
  const execPath = opts?.execPath ?? process.execPath
  if (!orcaBin || orcaBin.includes('/') || path.isAbsolute(orcaBin)) return orcaBin
  const candidates: string[] = []
  let dir = path.dirname(path.resolve(execPath))
  for (let depth = 0; depth < 6; depth++) {
    candidates.push(path.join(dir, 'Resources', 'bin', orcaBin))
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const home = process.env.HOME ?? ''
  if (home) candidates.push(path.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', orcaBin))
  candidates.push(path.join('/Applications', 'Orca.app', 'Contents', 'Resources', 'bin', orcaBin))
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) return candidate
    } catch {
      // 探测失败继续下一个候选
    }
  }
  return orcaBin
}

export function createActivator(deps: WorkerDeps = {}) {
  return function activate(orca: OrcaWorkerApi): void {
    const orcaBinRaw = deps.orcaBin ?? process.env.ORCA_CLI_COMMAND ?? 'orca'
    const orcaBin = resolveOrcaBinPath(orcaBinRaw, { execPath: deps.execPath })
    if (orcaBin === orcaBinRaw && !orcaBinRaw.includes('/') && !path.isAbsolute(orcaBinRaw)) {
      // 解析回退到裸名：多半是 worker 不在 Orca.app 内且 PATH 也没有 CLI，留一条诊断日志
      try {
        orca.log(`[cloud-progress] 未能在 Orca.app 内定位 CLI "${orcaBinRaw}"，按 PATH 查找；若「去查看」跳转失败请检查 PATH`)
      } catch {
        // 日志不可用时忽略
      }
    }
    const opener = deps.openInOs ?? defaultOpenInOs
    const cliRunner = deps.runOrcaCli ?? ((args: string[]) => defaultRunOrcaCli(orcaBin, args))
    const retryRunner = deps.runRetryJob ?? defaultRunRetryJob
    const enableWatcher = deps.enableWatcher ?? true
    const pollIntervalMs = deps.pollIntervalMs ?? 15000
    const enableNoticesCli = deps.enableNoticesCli ?? true
    const noticesCacheMs = deps.noticesCacheMs ?? 25_000
    const resolveChatOwnerBot = deps.resolveChatOwnerBot ?? ((chatSessionId: string) => defaultResolveChatOwnerBot(cliRunner, chatSessionId))

    let lastDigest = ''
    let lastBoardOnline = false
    let lastSnapshot: BoardSnapshot | null = null
    let knownPendingKeys = new Set<string>()
    let initializedNotify = false
    let cachedInboxItems: OrcaNoticeItem[] = []
    let cachedAutomationItems: OrcaNoticeItem[] = []
    let lastCliNoticesAt = 0
    let lastNoticeError: string | undefined
    let cliNoticesInFlight: Promise<void> | null = null
    let watcher: FSWatcher | null = null
    let watchedPath = ''
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null

    async function loadReviewRecords(): Promise<Record<string, ReviewRecord>> {
      try {
        const raw = await orca.storage.get(REVIEW_STORAGE_KEY)
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          return raw as unknown as Record<string, ReviewRecord>
        }
      } catch {
        // ignore
      }
      return {}
    }

    async function saveReviewRecords(records: Record<string, ReviewRecord>): Promise<void> {
      await orca.storage.set(REVIEW_STORAGE_KEY, records as any)
    }

    async function loadNoticeStore(): Promise<NoticeStoreState> {
      try {
        const raw = await orca.storage.get(NOTICES_STORAGE_KEY)
        return parseNoticeStore(raw)
      } catch {
        return parseNoticeStore(null)
      }
    }

    async function saveNoticeStore(state: NoticeStoreState): Promise<void> {
      await orca.storage.set(NOTICES_STORAGE_KEY, state as any)
    }

    async function refreshCliNotices(force: boolean, allowedRoot: string): Promise<void> {
      if (!enableNoticesCli) return
      const now = Date.now()
      if (!force && lastCliNoticesAt > 0 && now - lastCliNoticesAt < noticesCacheMs) return
      if (cliNoticesInFlight) {
        if (force || lastCliNoticesAt === 0) await cliNoticesInFlight
        return
      }
      cliNoticesInFlight = (async () => {
        const errors: string[] = []
        const [inboxRes, autoRes] = await Promise.allSettled([
          cliRunner(['orchestration', 'inbox', '--full', '--limit', '25']),
          cliRunner(['automations', 'runs', '--limit', '12'])
        ])
        const ts = Date.now()
        if (inboxRes.status === 'fulfilled') {
          const msgs = inboxRes.value?.result?.messages
          if (Array.isArray(msgs)) cachedInboxItems = normalizeInboxNotices(msgs, ts, allowedRoot)
        } else {
          errors.push(`收件箱：${inboxRes.reason instanceof Error ? inboxRes.reason.message : String(inboxRes.reason)}`)
        }
        if (autoRes.status === 'fulfilled') {
          const runs = autoRes.value?.result?.runs
          if (Array.isArray(runs)) cachedAutomationItems = normalizeAutomationNotices(runs, ts)
        } else {
          errors.push(`定时任务：${autoRes.reason instanceof Error ? autoRes.reason.message : String(autoRes.reason)}`)
        }
        lastCliNoticesAt = Date.now()
        lastNoticeError = errors.length > 0 ? errors.join('；') : undefined
      })().finally(() => {
        cliNoticesInFlight = null
      })
      if (force || lastCliNoticesAt === 0) {
        await cliNoticesInFlight
      }
    }

    async function buildNoticeSnapshot(
      forceCli: boolean,
      allowedRoot: string,
      demoNotices?: OrcaNoticeFeed
    ): Promise<OrcaNoticeFeed> {
      const now = Date.now()
      let store = await loadNoticeStore()
      try {
        const listed = await orca.host.call('workspace.list', { includeStatus: true })
        const rows = Array.isArray(listed?.workspaces) ? (listed.workspaces as RawWorkspaceRow[]) : []
        const { nextState, changed } = detectWorkspaceNotices(rows, store, now)
        if (changed) {
          store = nextState
          await saveNoticeStore(store)
        }
      } catch {
        // 测试或旧版宿主无 status 时保留已有事件
      }
      await refreshCliNotices(forceCli, allowedRoot)
      const hasLive = store.events.length > 0 || cachedInboxItems.length > 0 || cachedAutomationItems.length > 0
      const baseEvents = !hasLive && demoNotices ? demoNotices.items : store.events
      return buildNoticeFeed(
        baseEvents,
        cachedInboxItems,
        cachedAutomationItems,
        store.readAt,
        Date.now(),
        hasLive ? lastNoticeError : undefined,
        { clearedAt: store.clearedAt, dismissedIds: store.dismissedIds }
      )
    }

    async function readRuntimeConfig(): Promise<RuntimeConfig> {
      let all: Record<string, any> = {}
      try {
        all = await orca.settings.get()
      } catch {
        // fallback to defaults
      }
      const apiUrl =
        deps.apiUrl ??
        (typeof all.apiUrl === 'string' && all.apiUrl.trim() ? all.apiUrl.trim() : '') ??
        process.env.ORCA_CLOUD_PROGRESS_API_URL ??
        DEFAULT_BOARD_API
      const jobsPath =
        deps.jobsPath ??
        (typeof all.jobsPath === 'string' && all.jobsPath.trim() ? all.jobsPath.trim() : '') ??
        process.env.ORCA_CLOUD_PROGRESS_JOBS_PATH ??
        ''
      const allowedRoot =
        deps.allowedRoot ??
        (typeof all.allowedRoot === 'string' && all.allowedRoot.trim() ? all.allowedRoot.trim() : '') ??
        process.env.ORCA_CLOUD_PROGRESS_ROOT ??
        os.homedir()
      return {
        apiUrl: apiUrl || DEFAULT_BOARD_API,
        jobsPath,
        allowedRoot: allowedRoot || os.homedir(),
        showCompleted: all.showCompleted !== false,
        notifyOnReady: all.notifyOnReady === true,
        demoMode: all.demoMode !== false
      }
    }

    function ensureWatcher(jobsPath: string): void {
      if (!enableWatcher || !jobsPath || jobsPath === watchedPath) return
      if (watcher) {
        try {
          watcher.close()
        } catch {
          // ignore
        }
        watcher = null
      }
      watchedPath = jobsPath
      const stateDir = path.dirname(jobsPath)
      const jobsBase = path.basename(jobsPath).toLowerCase()
      try {
        watcher = watch(stateDir, (_eventType, filename) => {
          if (filename && String(filename).toLowerCase() !== jobsBase) return
          if (debounceTimer) clearTimeout(debounceTimer)
          debounceTimer = setTimeout(() => {
            void fetchAndBroadcast(false)
          }, 500)
        })
        watcher.on('error', () => {
          // ignore
        })
      } catch {
        // 降级定时轮询
      }
    }

    async function updateStatusBar(snap: BoardSnapshot): Promise<void> {
      try {
        await orca.host.call('statusBar.update', buildStatusBarPayload(snap))
      } catch {
        // 兼容测试环境
      }
    }

    async function buildFullSnapshot(forceNotices = false): Promise<BoardSnapshot> {
      const [cfg, records] = await Promise.all([readRuntimeConfig(), loadReviewRecords()])
      ensureWatcher(cfg.jobsPath)
      const raw = await loadRawSnapshot(cfg, deps)
      const [snapBase, notices] = await Promise.all([
        Promise.resolve(applyReviewState(raw, records, cfg.showCompleted)),
        buildNoticeSnapshot(forceNotices, cfg.allowedRoot, raw.source === 'demo' ? raw.notices : undefined)
      ])
      const snap = { ...snapBase, notices }
      lastBoardOnline = snap.online

      const pendingNow = snap.cards.filter((c) => c.group === 'pending_review')
      if (initializedNotify && cfg.notifyOnReady && snap.source !== 'demo') {
        for (const card of pendingNow) {
          const key = `${card.job}:${card.reviewToken}`
          if (!knownPendingKeys.has(key)) {
            try {
              await orca.host.call('notifications.show', {
                title: '云端成品已就绪，等你审看',
                body: `${card.title}（${card.checksBrief || '已通过校验'}）`
              })
            } catch {
              // ignore
            }
          }
        }
      }
      knownPendingKeys = new Set(pendingNow.map((c) => `${c.job}:${c.reviewToken}`))
      initializedNotify = true
      lastSnapshot = snap
      return snap
    }

    function digestSnapshot(snap: BoardSnapshot): string {
      return JSON.stringify({
        s: snap.source,
        o: snap.online,
        sc: snap.showCompleted,
        c: snap.counts,
        n: snap.notices
          ? [
              snap.notices.items.length,
              snap.notices.unreadCount,
              snap.notices.readAt,
              snap.notices.items[0]?.id ?? '',
              snap.notices.items[snap.notices.items.length - 1]?.id ?? ''
            ]
          : null,
        cards: snap.cards.map((x) => [
          x.job,
          x.group,
          x.liveKey,
          x.liveDetail,
          x.reviewed,
          x.ageBadge,
          x.versionCount,
          x.files.length
        ])
      })
    }

    function postUpdatedNoticesOnly(store: NoticeStoreState): void {
      if (!lastSnapshot) return
      const hasLive = store.events.length > 0 || cachedInboxItems.length > 0 || cachedAutomationItems.length > 0
      const baseEvents = !hasLive && lastSnapshot.source === 'demo' && lastSnapshot.notices
        ? lastSnapshot.notices.items
        : store.events
      const notices = buildNoticeFeed(
        baseEvents,
        cachedInboxItems,
        cachedAutomationItems,
        store.readAt,
        Date.now(),
        hasLive ? lastNoticeError : undefined,
        { clearedAt: store.clearedAt, dismissedIds: store.dismissedIds }
      )
      const nextSnap: BoardSnapshot = { ...lastSnapshot, notices }
      lastSnapshot = nextSnap
      lastDigest = digestSnapshot(nextSnap)
      orca.panels.post('bridge.updated', nextSnap)
    }

    async function fetchAndBroadcast(force = false): Promise<BoardSnapshot> {
      const snap = await buildFullSnapshot(force)
      await updateStatusBar(snap)
      const digest = digestSnapshot(snap)
      if (force || digest !== lastDigest) {
        lastDigest = digest
        orca.panels.post('bridge.updated', snap)
      }
      return snap
    }

    async function isBoardServerReachable(apiUrl: string): Promise<boolean> {
      if (lastBoardOnline) return true
      try {
        const parsed = new URL(apiUrl)
        const healthUrl = `${parsed.origin}/health`
        const ac = new AbortController()
        const timer = setTimeout(() => ac.abort(), 600)
        try {
          const res = await (deps.fetchBoard ?? defaultFetchBoard)(healthUrl, ac.signal)
          if (res && res.ok) {
            lastBoardOnline = true
            return true
          }
        } finally {
          clearTimeout(timer)
        }
      } catch {
        // offline
      }
      return false
    }

    orca.commands.register('cloudProgress.openPanel', async () => {
      try {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
        return '已切换右侧边栏'
      } catch (err) {
        return `打开面板失败：${err instanceof Error ? err.message : String(err)}`
      }
    })

    orca.panels.handle('bridge.snapshot', async (input) => {
      const snap = await buildFullSnapshot(Boolean(input?.force))
      await updateStatusBar(snap)
      if (input?.force) lastDigest = ''
      return snap
    })

    orca.panels.handle('bridge.openPath', async ({ path: targetPath, kind, label, external }): Promise<ActionResult> => {
      try {
        const cfg = await readRuntimeConfig()
        const resolved = await validateAllowedPath(targetPath, cfg.allowedRoot)
        const name = label || path.basename(resolved) || resolved
        if (kind === 'file' && !external && (await isBoardServerReachable(cfg.apiUrl))) {
          const rootReal = await realpath(cfg.allowedRoot)
          const previewUrl = buildLocalPreviewUrl(resolved, rootReal, cfg.apiUrl, label)
          if (previewUrl) {
            const openedInOrca = await openUrlInOrcaTab(orca, previewUrl, cliRunner)
            if (openedInOrca) {
              return { ok: true, message: `已在 Orca 标签页打开：${name}` }
            }
          }
        }
        await opener(resolved, kind)
        return {
          ok: true,
          message: kind === 'dir' ? `已打开目录：${path.basename(resolved) || resolved}` : `已打开：${name}`
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        orca.log(`openPath failed: ${reason}`)
        return { ok: false, message: `打开失败：${reason}` }
      }
    })

    orca.panels.handle('bridge.openUrlInOrca', async ({ url, title }): Promise<ActionResult> => {
      const cleanUrl = String(url || '').trim()
      if (!/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(cleanUrl)) {
        return { ok: false, message: '仅允许在 Orca 内打开本机预览地址' }
      }
      const opened = await openUrlInOrcaTab(orca, cleanUrl, cliRunner)
      if (opened) {
        return { ok: true, message: `已在 Orca 标签页打开：${title || cleanUrl}` }
      }
      return { ok: false, message: '未能在当前窗口新建 Orca 标签页，请稍后重试' }
    })

    orca.panels.handle('bridge.jumpToOrigin', async (input): Promise<ActionResult> => {
      const res = await jumpToOriginWorkspaceOrChat(orca, input, cliRunner)
      if (!res.ok) orca.log(`jumpToOrigin failed: ${res.message}`)
      return res
    })

    orca.panels.handle('bridge.retryJob', async ({ job }): Promise<ActionResult> => {
      const cfg = await readRuntimeConfig()
      const res = await retryRunner(job, cfg.apiUrl)
      if (res.ok) await fetchAndBroadcast(true)
      else orca.log(`retryJob failed: ${res.message}`)
      return res
    })

    orca.panels.handle('bridge.markReviewed', async ({ job, reviewToken }): Promise<ActionResult> => {
      const records = await loadReviewRecords()
      records[job] = { token: reviewToken, at: new Date().toISOString(), reopened: false }
      await saveReviewRecords(records)
      await fetchAndBroadcast(true)
      return { ok: true, message: '已确认审完并归档（不会上传或重发）' }
    })

    orca.panels.handle('bridge.reopenReview', async ({ job }): Promise<ActionResult> => {
      const records = await loadReviewRecords()
      records[job] = { token: '', at: new Date().toISOString(), reopened: true }
      await saveReviewRecords(records)
      await fetchAndBroadcast(true)
      return { ok: true, message: '已移回「待审核」列表' }
    })

    orca.panels.handle('bridge.sendFeedback', async (input: FeedbackInput): Promise<ActionResult> => {
      const text = String(input.text || '').trim()
      const chat = normalizeChatId(String(input.originChat || ''))
      if (!text) return { ok: false, message: '请先输入需要修改的地方' }
      if (!chat) return { ok: false, message: '该任务未绑定原对话，请打开目录手动跟进' }

      const message = `【针对成品「${input.title}」的修改意见】\n${text}\n（请据此调整后再重新出一版）`
      try {
        if (/^term_[A-Za-z0-9_-]{3,128}$/.test(chat)) {
          await cliRunner(['orchestration', 'send', '--to', chat, '--subject', `修改意见：${input.title}`, '--body', message])
        } else {
          await cliRunner(['agent', 'send', `orca_session_id:${chat}`, message])
        }
        return { ok: true, message: '修改意见已发给原对话' }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        orca.log(`sendFeedback failed: ${reason}`)
        return { ok: false, message: `发送失败：${reason}` }
      }
    })

    orca.panels.handle('bridge.markNoticesRead', async (input): Promise<ActionResult> => {
      const store = await loadNoticeStore()
      const targetAt = typeof input?.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now()
      store.readAt = Math.max(store.readAt, targetAt)
      await saveNoticeStore(store)
      postUpdatedNoticesOnly(store)
      return { ok: true, message: '已全部标为已读' }
    })

    orca.panels.handle('bridge.dismissNotice', async (input): Promise<ActionResult> => {
      const id = String(input?.id || '').trim()
      if (!id) return { ok: false, message: '缺少提醒标识' }
      const store = await loadNoticeStore()
      store.dismissedIds = store.dismissedIds.includes(id)
        ? store.dismissedIds
        : [...store.dismissedIds, id].slice(-MAX_DISMISSED_IDS)
      store.events = store.events.filter((e) => e.id !== id)
      await saveNoticeStore(store)
      postUpdatedNoticesOnly(store)
      return { ok: true, message: '已消掉这条提醒' }
    })

    orca.panels.handle('bridge.clearNotices', async (input): Promise<ActionResult> => {
      const store = await loadNoticeStore()
      const targetAt = typeof input?.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now()
      store.clearedAt = Math.max(store.clearedAt, targetAt)
      store.readAt = Math.max(store.readAt, targetAt)
      store.events = []
      store.dismissedIds = []
      await saveNoticeStore(store)
      postUpdatedNoticesOnly(store)
      return { ok: true, message: '已清空当前提醒' }
    })

    orca.panels.handle('bridge.openNoticeTarget', async (input): Promise<ActionResult> => {
      const workspaceId = String(input?.workspaceId || '').trim()
      const workspaceName = String(input?.workspaceName || '').trim()
      const chatId = normalizeChatId(String(input?.chatId || ''))
      const terminalId = String(input?.terminalId || '').trim()
      let originBot = String(input?.originBot || '').trim()

      // 定时任务类通知无 originBot 字段：按 chatSessionId 反查 owner bot（bot list + bot chats 遍历）
      if (chatId && !originBot) {
        try {
          originBot = (await resolveChatOwnerBot(chatId)) || ''
        } catch {
          originBot = ''
        }
      }

      if (terminalId && /^term_[A-Za-z0-9_-]{3,128}$/.test(terminalId)) {
        try {
          await cliRunner(['terminal', 'switch', '--terminal', terminalId])
          return { ok: true, message: `已切到终端：${workspaceName || terminalId}` }
        } catch {
          // 继续回退
        }
      }
      if (chatId) {
        const res = await jumpToOriginWorkspaceOrChat(
          orca,
          { job: input.id, originBot, originChat: chatId },
          cliRunner
        )
        if (res.ok) return res
      }
      if (workspaceId) {
        try {
          await orca.host.call('workspace.open', { workspaceId })
          return { ok: true, message: `已打开工作区：${workspaceName || workspaceId}` }
        } catch {
          // 继续按名称兜底
        }
      }
      if (workspaceName) {
        try {
          const listed = await orca.host.call('workspace.list', {})
          const ws = Array.isArray(listed?.workspaces) ? listed.workspaces : []
          const hit = ws.find((w: any) => w.name === workspaceName || w.project === workspaceName)
          if (hit?.id) {
            await orca.host.call('workspace.open', { workspaceId: hit.id })
            return { ok: true, message: `已打开工作区：${hit.name}` }
          }
        } catch {
          // ignore
        }
      }
      const why = [
        chatId ? `chat ${chatId} 的 owner bot${originBot ? `（${originBot}）` : ''} 打不开或不存在` : null,
        workspaceName ? `工作区「${workspaceName}」不在当前已打开列表中` : null
      ]
        .filter(Boolean)
        .join('；')
      return { ok: false, message: `这条提醒打不开：${why || '没有关联的 chat / 工作区信息'}` }
    })

    const settingsSub = orca.settings.onDidChange(() => {
      void fetchAndBroadcast(true)
    })

    void fetchAndBroadcast(false)

    if (enableWatcher && pollIntervalMs > 0) {
      pollTimer = setInterval(() => {
        void fetchAndBroadcast(false)
      }, pollIntervalMs)
      if (typeof pollTimer.unref === 'function') {
        pollTimer.unref()
      }
    }

    activeCleanup = () => {
      settingsSub.dispose()
      if (debounceTimer) clearTimeout(debounceTimer)
      if (pollTimer) clearInterval(pollTimer)
      if (watcher) {
        try {
          watcher.close()
        } catch {
          // ignore
        }
      }
      watcher = null
      debounceTimer = null
      pollTimer = null
    }
  }
}

export default createActivator()

export function deactivate(): void {
  if (activeCleanup) {
    activeCleanup()
    activeCleanup = null
  }
}
