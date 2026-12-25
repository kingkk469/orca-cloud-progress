import path from 'node:path'
import type { OrcaNoticeFeed, OrcaNoticeItem } from './protocol'

export const NOTICES_STORAGE_KEY = 'orca.notices.v1'
export const MAX_STORED_EVENTS = 60
export const MAX_DISPLAY_NOTICES = 30
export const MAX_DISMISSED_IDS = 200
const MAX_BODY_LEN = 800
const MAX_DETAIL_LEN = 110

export interface WorkspaceStatusSnap {
  state: string
  unread: boolean
  lastActivityAt: number | null
}

export interface NoticeStoreState {
  readAt: number
  clearedAt: number
  dismissedIds: string[]
  lastWsStatus: Record<string, WorkspaceStatusSnap>
  events: OrcaNoticeItem[]
}

export function emptyNoticeStore(): NoticeStoreState {
  return { readAt: 0, clearedAt: 0, dismissedIds: [], lastWsStatus: {}, events: [] }
}

export function parseNoticeStore(raw: unknown): NoticeStoreState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyNoticeStore()
  const obj = raw as Record<string, unknown>
  const readAt = typeof obj.readAt === 'number' && Number.isFinite(obj.readAt) ? obj.readAt : 0
  const clearedAt = typeof obj.clearedAt === 'number' && Number.isFinite(obj.clearedAt) ? obj.clearedAt : 0
  const dismissedIds = Array.isArray(obj.dismissedIds)
    ? obj.dismissedIds.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(-MAX_DISMISSED_IDS)
    : []
  const lastWsStatus: Record<string, WorkspaceStatusSnap> = {}
  if (obj.lastWsStatus && typeof obj.lastWsStatus === 'object' && !Array.isArray(obj.lastWsStatus)) {
    for (const [k, v] of Object.entries(obj.lastWsStatus as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const row = v as Record<string, unknown>
      lastWsStatus[k] = {
        state: typeof row.state === 'string' ? row.state : 'inactive',
        unread: Boolean(row.unread),
        lastActivityAt: typeof row.lastActivityAt === 'number' && Number.isFinite(row.lastActivityAt) ? row.lastActivityAt : null
      }
    }
  }
  const events: OrcaNoticeItem[] = []
  if (Array.isArray(obj.events)) {
    for (const row of obj.events) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const r = row as Record<string, unknown>
      if (typeof r.id !== 'string' || typeof r.title !== 'string' || typeof r.at !== 'number') continue
      events.push({
        id: r.id,
        source: r.source === 'inbox' || r.source === 'automation' ? r.source : 'status',
        kind:
          r.kind === 'attention' ||
          r.kind === 'reminder' ||
          r.kind === 'automation' ||
          r.kind === 'message'
            ? r.kind
            : 'status',
        sourceLabel: typeof r.sourceLabel === 'string' ? r.sourceLabel : '状态提醒',
        title: r.title,
        detail: typeof r.detail === 'string' ? r.detail : '',
        ...(typeof r.body === 'string' && r.body ? { body: r.body } : {}),
        at: r.at,
        unread: Boolean(r.unread),
        ...(typeof r.workspaceId === 'string' && r.workspaceId ? { workspaceId: r.workspaceId } : {}),
        ...(typeof r.workspaceName === 'string' && r.workspaceName ? { workspaceName: r.workspaceName } : {}),
        ...(typeof r.chatId === 'string' && r.chatId ? { chatId: r.chatId } : {}),
        ...(typeof r.terminalId === 'string' && r.terminalId ? { terminalId: r.terminalId } : {}),
        ...(typeof r.originBot === 'string' && r.originBot ? { originBot: r.originBot } : {}),
        ...(typeof r.reportPath === 'string' && r.reportPath ? { reportPath: r.reportPath } : {})
      })
    }
  }
  return { readAt, clearedAt, dismissedIds, lastWsStatus, events: events.slice(0, MAX_STORED_EVENTS) }
}

function cleanText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/<<<\n?|\n?>>>/g, '')
    .trim()
}

function truncateText(text: string, maxLen: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(0, maxLen - 1)).trim()}…`
}

function extractChatSessionId(handle: string): string | undefined {
  const s = handle.trim()
  if (s.startsWith('orca_session_id:')) {
    const id = s.slice('orca_session_id:'.length).trim()
    return id || undefined
  }
  return undefined
}

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim())
    if (Number.isFinite(ms) && ms > 0) return ms
  }
  return fallback
}

function isWithinAllowedRoot(candidate: string, allowedRoot: string): boolean {
  if (!allowedRoot) return false
  const rootNorm = path.resolve(allowedRoot)
  const targetNorm = path.resolve(candidate)
  const rel = path.relative(rootNorm, targetNorm)
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function safeReportPath(value: unknown, allowedRoot?: string): string | undefined {
  if (typeof value !== 'string' || !allowedRoot) return undefined
  const s = value.trim()
  if (!s) return undefined
  try {
    return isWithinAllowedRoot(s, allowedRoot) ? s : undefined
  } catch {
    return undefined
  }
}

export interface RawWorkspaceRow {
  id: string
  name: string
  project?: string | null
  hostId?: string | null
  status?: {
    state?: string
    unread?: boolean
    terminalCount?: number
    lastActivityAt?: number | null
  }
}

export function detectWorkspaceNotices(
  workspaces: RawWorkspaceRow[],
  prev: NoticeStoreState,
  now: number
): { nextState: NoticeStoreState; changed: boolean } {
  const localRows = workspaces.filter((w) => w && w.id && (!w.hostId || w.hostId === 'local'))
  const isFirstRun = Object.keys(prev.lastWsStatus).length === 0
  const nextWsStatus: Record<string, WorkspaceStatusSnap> = {}
  const newEvents: OrcaNoticeItem[] = []
  let statusChanged = false

  for (const w of localRows) {
    const st = w.status
    const state = typeof st?.state === 'string' ? st.state : 'inactive'
    const unread = Boolean(st?.unread)
    const lastActivityAt = typeof st?.lastActivityAt === 'number' && Number.isFinite(st.lastActivityAt) ? st.lastActivityAt : null
    nextWsStatus[w.id] = { state, unread, lastActivityAt }

    const old = prev.lastWsStatus[w.id]
    if (!old) {
      if (isFirstRun && (state === 'permission' || unread)) {
        const at = lastActivityAt && lastActivityAt <= now + 60_000 ? lastActivityAt : now
        newEvents.push({
          id: `ws:${w.id}:${state === 'permission' ? 'perm' : 'unread'}:${at}`,
          source: 'status',
          kind: state === 'permission' ? 'attention' : 'status',
          sourceLabel: state === 'permission' ? '需你处理' : '状态提醒',
          title: state === 'permission' ? `${w.name} 等待你审批或输入` : `${w.name} 有未读动态`,
          detail:
            state === 'permission'
              ? 'Orca 正在等你的确认或输入，点「去查看」直达该窗口。'
              : state === 'done'
                ? '代理已跑完这一轮，等你查看结果。'
                : '该工作区目前有未读活动。',
          at,
          unread: true,
          workspaceId: w.id,
          workspaceName: w.name
        })
      }
      statusChanged = true
      continue
    }

    if (old.state !== state || old.unread !== unread || old.lastActivityAt !== lastActivityAt) {
      statusChanged = true
    }

    const eventAt = now
    if (state === 'permission' && old.state !== 'permission') {
      newEvents.push({
        id: `ws:${w.id}:perm:${eventAt}`,
        source: 'status',
        kind: 'attention',
        sourceLabel: '需你处理',
        title: `${w.name} 等待你审批或输入`,
        detail: 'Orca 正在等你的确认或输入，点「去查看」直接跳过去。',
        at: eventAt,
        unread: true,
        workspaceId: w.id,
        workspaceName: w.name
      })
    } else if (old.state === 'working' && state === 'done') {
      newEvents.push({
        id: `ws:${w.id}:done:${eventAt}`,
        source: 'status',
        kind: 'message',
        sourceLabel: '刚完成',
        title: `${w.name} 任务已跑完`,
        detail: '代理刚完成本轮执行，点「去查看」验收结果。',
        at: eventAt,
        unread: true,
        workspaceId: w.id,
        workspaceName: w.name
      })
    } else if (!old.unread && unread) {
      newEvents.push({
        id: `ws:${w.id}:unread:${lastActivityAt ?? eventAt}`,
        source: 'status',
        kind: 'status',
        sourceLabel: '状态提醒',
        title: `${w.name} 有新回复未读`,
        detail: state === 'done' ? '代理刚跑完并留下新回复，等你查看。' : '该工作区产生了新的未读消息。',
        at: eventAt,
        unread: true,
        workspaceId: w.id,
        workspaceName: w.name
      })
    }
  }

  if (Object.keys(prev.lastWsStatus).length !== Object.keys(nextWsStatus).length) {
    statusChanged = true
  }

  const trimmedNew = isFirstRun
    ? newEvents.sort((a, b) => b.at - a.at).slice(0, 5)
    : newEvents

  if (trimmedNew.length === 0 && !statusChanged) {
    return { nextState: prev, changed: false }
  }

  const seen = new Set<string>()
  const merged: OrcaNoticeItem[] = []
  const dismissedSet = new Set(prev.dismissedIds)
  for (const item of [...trimmedNew, ...prev.events]) {
    if (seen.has(item.id)) continue
    if (dismissedSet.has(item.id)) continue
    if (item.at <= prev.clearedAt) continue
    // 工作区状态已恢复时自动消掉旧的「需你处理 / 未读」提示，免手动清理
    if (item.source === 'status' && item.workspaceId) {
      const live = nextWsStatus[item.workspaceId]
      if (live) {
        if (item.id.includes(':perm:') && live.state !== 'permission') {
          statusChanged = true
          continue
        }
        if (item.id.includes(':unread:') && !live.unread) {
          statusChanged = true
          continue
        }
      }
    }
    seen.add(item.id)
    merged.push(item)
    if (merged.length >= MAX_STORED_EVENTS) break
  }

  return {
    nextState: {
      readAt: prev.readAt,
      clearedAt: prev.clearedAt,
      dismissedIds: prev.dismissedIds,
      lastWsStatus: nextWsStatus,
      events: merged
    },
    changed: true
  }
}

function prettifyInboxSubject(fromHandle: string, type: string, subject: string): {
  kind: OrcaNoticeItem['kind']
  sourceLabel: string
  title: string
} {
  const s = subject.trim()
  if (fromHandle === 'orca:items') {
    const updMatch = s.match(/^Your owner updated\s*\(item\s+(\d+)\s+"([^"]+)"\)/i)
    if (updMatch) {
      return { kind: 'reminder', sourceLabel: 'Orca 提醒', title: `事项 #${updMatch[1]} 更新：${updMatch[2]}` }
    }
    const chkMatch = s.match(/^Orca checked back\s*\(item\s+(\d+)\s+"([^"]+)"\)/i)
    if (chkMatch) {
      return { kind: 'attention', sourceLabel: 'Orca 追问', title: `事项 #${chkMatch[1]} 待跟进：${chkMatch[2]}` }
    }
    return { kind: 'reminder', sourceLabel: 'Orca 提醒', title: s || '事项状态有更新' }
  }
  if (type === 'worker_done') {
    return { kind: 'message', sourceLabel: '子任务完成', title: s || '后台子任务已完成' }
  }
  if (type === 'question') {
    return { kind: 'attention', sourceLabel: '等你拍板', title: s || '有代理发来问题等你决定' }
  }
  if (type === 'handoff') {
    return { kind: 'message', sourceLabel: '交接消息', title: s || '收到一条交接消息' }
  }
  return { kind: 'message', sourceLabel: '代理消息', title: s || '收到一条新消息' }
}

function prettifyInboxBody(fromHandle: string, bodyRaw: string): string {
  const cleaned = cleanText(bodyRaw)
  if (!cleaned) return ''
  if (fromHandle === 'orca:items') {
    return cleaned
      .replace(/^Your owner changed item \d+ "[^"]+":\s*/i, '')
      .replace(/^Orca changed item \d+ "[^"]+":\s*/i, '')
      .replace(/^- item \d+ "[^"]+":\s*/gm, '• ')
      .trim()
  }
  return cleaned
}

export function normalizeInboxNotices(
  messages: unknown[],
  now: number,
  allowedRoot?: string
): OrcaNoticeItem[] {
  const out: OrcaNoticeItem[] = []
  for (const raw of messages) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const m = raw as Record<string, unknown>
    const id = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : ''
    if (!id) continue
    const fromHandle = String(m.from_handle ?? m.from ?? '').trim()
    const toHandle = String(m.to_handle ?? m.to ?? '').trim()
    const type = String(m.type ?? '').trim()
    const subject = String(m.subject ?? '').trim()
    const { kind, sourceLabel, title } = prettifyInboxSubject(fromHandle, type, subject)
    const fullBody = prettifyInboxBody(fromHandle, String(m.body ?? ''))
    const truncatedBody = fullBody.length > MAX_BODY_LEN ? `${fullBody.slice(0, MAX_BODY_LEN - 1)}…` : fullBody
    const detail = truncateText(fullBody || subject, MAX_DETAIL_LEN)
    const at = parseTimestamp(m.created_at ?? m.delivered_at, now)

    let reportPath: string | undefined
    const payload = m.payload
    if (typeof payload === 'string' && payload.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(payload) as Record<string, unknown>
        reportPath = safeReportPath(parsed.reportPath, allowedRoot)
      } catch {
        // ignore malformed payload JSON
      }
    } else if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      reportPath = safeReportPath((payload as Record<string, unknown>).reportPath, allowedRoot)
    }

    const chatId = extractChatSessionId(toHandle) || extractChatSessionId(fromHandle)
    out.push({
      id: `inbox:${id}`,
      source: 'inbox',
      kind,
      sourceLabel,
      title,
      detail,
      ...(truncatedBody && truncatedBody !== detail ? { body: truncatedBody } : {}),
      at,
      unread: true,
      ...(chatId ? { chatId } : {}),
      ...(reportPath ? { reportPath } : {})
    })
  }
  return out
}

const AUTOMATION_STATUS_MAP: Record<string, { label: string; attention: boolean }> = {
  completed: { label: '已跑完', attention: false },
  succeeded: { label: '已跑完', attention: false },
  failed: { label: '执行失败', attention: true },
  error: { label: '执行失败', attention: true },
  timed_out: { label: '已超时', attention: true },
  cancelled: { label: '已取消', attention: false },
  running: { label: '运行中', attention: false },
  dispatched: { label: '已派发', attention: false },
  queued: { label: '排队中', attention: false }
}

export function normalizeAutomationNotices(runs: unknown[], now: number): OrcaNoticeItem[] {
  const out: OrcaNoticeItem[] = []
  for (const raw of runs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const r = raw as Record<string, unknown>
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : ''
    if (!id) continue
    const rawStatus = String(r.status ?? '').trim().toLowerCase()
    const mapped = AUTOMATION_STATUS_MAP[rawStatus] ?? { label: rawStatus || '已触发', attention: false }
    const titleBase = String(r.title ?? '').trim() || '定时自动化任务'
    const wsName = typeof r.workspaceDisplayName === 'string' ? r.workspaceDisplayName.trim() : ''
    const errText = cleanText(r.error)
    const detail = errText
      ? `${mapped.label}：${truncateText(errText, MAX_DETAIL_LEN)}`
      : wsName
        ? `${mapped.label} · 工作区：${wsName}`
        : `定时任务${mapped.label}`
    const at = parseTimestamp(r.startedAt ?? r.scheduledFor ?? r.createdAt, now)
    const chatId = typeof r.chatSessionId === 'string' && r.chatSessionId.trim() ? r.chatSessionId.trim() : undefined
    const terminalId = typeof r.terminalSessionId === 'string' && r.terminalSessionId.trim() ? r.terminalSessionId.trim() : undefined
    const workspaceId = typeof r.workspaceId === 'string' && r.workspaceId.trim() ? r.workspaceId.trim() : undefined

    out.push({
      id: `auto:${id}:${rawStatus}`,
      source: 'automation',
      kind: mapped.attention ? 'attention' : 'automation',
      sourceLabel: mapped.attention ? '定时异常' : '定时提醒',
      title: `${titleBase}（${mapped.label}）`,
      detail,
      ...(errText && errText.length > MAX_DETAIL_LEN ? { body: errText.slice(0, MAX_BODY_LEN) } : {}),
      at,
      unread: true,
      ...(workspaceId ? { workspaceId } : {}),
      ...(wsName ? { workspaceName: wsName } : {}),
      ...(chatId ? { chatId } : {}),
      ...(terminalId ? { terminalId } : {})
    })
  }
  return out
}

export function buildNoticeFeed(
  storedEvents: OrcaNoticeItem[],
  inboxItems: OrcaNoticeItem[],
  automationItems: OrcaNoticeItem[],
  readAt: number,
  now: number,
  error?: string,
  opts?: { clearedAt?: number; dismissedIds?: readonly string[] }
): OrcaNoticeFeed {
  const clearedAt = opts?.clearedAt ?? 0
  const dismissedSet = new Set(opts?.dismissedIds ?? [])
  const seen = new Set<string>()
  const merged: OrcaNoticeItem[] = []
  for (const item of [...storedEvents, ...inboxItems, ...automationItems]) {
    if (!item || !item.id || seen.has(item.id)) continue
    if (dismissedSet.has(item.id)) continue
    if (item.at <= clearedAt) continue
    seen.add(item.id)
    merged.push({
      ...item,
      unread: item.at > readAt
    })
  }
  merged.sort((a, b) => b.at - a.at)
  const items = merged.slice(0, MAX_DISPLAY_NOTICES)
  const unreadCount = items.filter((x) => x.unread).length
  return {
    items,
    unreadCount,
    readAt,
    updatedAt: new Date(now).toISOString(),
    ...(error ? { error } : {})
  }
}
