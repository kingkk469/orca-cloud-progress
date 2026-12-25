// Panel <-> Worker 通信协议（单一类型真源）

export type TaskGroup = 'pending_review' | 'action_needed' | 'running' | 'completed'
export type LiveKey = 'waiting_pickup' | 'claude_coding' | 'rendering' | 'ready_review' | 'failed_stuck'
export type StepState = 'done' | 'active' | 'pending' | 'failed'

export interface StepItem {
  id: string
  label: string
  state: StepState
}

export interface FileCardItem {
  name: string
  label: string
  desc: string
  ext: string
  path: string
  sizeKb: number
  isImage: boolean
}

export interface VersionItem {
  job: string
  title: string
  group: TaskGroup
  liveLabel: string
  timeText: string
  hasFiles: boolean
  primaryFile: string | null
  primaryLabel: string
  openDir: string | null
  isCurrent: boolean
}

export interface BridgeCard {
  job: string
  title: string
  subtitle: string
  group: TaskGroup
  stage: string
  stageText: string
  liveStep: number
  liveKey: LiveKey
  liveLabel: string
  liveDetail: string
  liveSince: string | null
  livePulse: boolean
  waitOverdue: boolean
  refHint: string
  steps: StepItem[]
  files: FileCardItem[]
  filesSourceLabel: string
  versionCount: number
  versions: VersionItem[]
  mode: string
  modeLabel: string
  origin: string
  originBot: string
  originChat: string
  projectDir: string
  sent: string | null
  returned: string | null
  ageBadge: string
  timeText: string
  issueText: string
  rawFailure: string
  checksBrief: string
  openDir: string | null
  primaryFile: string | null
  primaryLabel: string
  cloudSession: string | null
  renderUrl: string | null
  actionsUrl: string | null
  canRetry: boolean
  canJump: boolean
  canSendFeedback: boolean
  reviewed: boolean
  reviewToken: string
  sortTs: number
}

export interface BoardCounts {
  pending_review: number
  action_needed: number
  running: number
  completed: number
}

export type OrcaNoticeSource = 'status' | 'inbox' | 'automation'
export type OrcaNoticeKind = 'attention' | 'reminder' | 'automation' | 'message' | 'status'

export interface OrcaNoticeItem {
  id: string
  source: OrcaNoticeSource
  kind: OrcaNoticeKind
  sourceLabel: string
  title: string
  detail: string
  body?: string
  at: number
  unread: boolean
  workspaceId?: string
  workspaceName?: string
  chatId?: string
  terminalId?: string
  originBot?: string
  reportPath?: string
}

export interface OrcaNoticeFeed {
  items: OrcaNoticeItem[]
  unreadCount: number
  readAt: number
  updatedAt: string
  error?: string
}

export interface BoardSnapshot {
  source: 'api' | 'file' | 'demo' | 'empty'
  serviceLabel: string
  online: boolean
  updatedAt: string
  cadenceLabel: string
  showCompleted: boolean
  counts: BoardCounts
  cards: BridgeCard[]
  notices?: OrcaNoticeFeed
  error?: string
}

export interface ActionResult {
  ok: boolean
  message: string
}

export interface JumpOriginInput {
  job: string
  originBot?: string
  originChat?: string
  projectDir?: string
  mode?: string
}

export interface FeedbackInput {
  job: string
  title: string
  originBot?: string
  originChat?: string
  text: string
}

declare module 'orca' {
  interface PluginRequests {
    /** 读取最新云端任务进度、实时心跳与持久化审查状态 */
    'bridge.snapshot': { input?: { force?: boolean }; output: BoardSnapshot }
    /** 一键打开本地目录或直接在 Orca 内置标签页预览文件 */
    'bridge.openPath': {
      input: { path: string; kind: 'dir' | 'file'; label?: string; external?: boolean }
      output: ActionResult
    }
    /** 直接在 Orca 内置标签页打开本地看板或预览地址 */
    'bridge.openUrlInOrca': { input: { url: string; title?: string }; output: ActionResult }
    /** 三级精准跳转对应的 Orca 对话 / 终端 / 项目工作区 */
    'bridge.jumpToOrigin': { input: JumpOriginInput; output: ActionResult }
    /** 触发远程或本地服务重新执行失败任务 */
    'bridge.retryJob': { input: { job: string }; output: ActionResult }
    /** 满意归档：手动确认已审（持久化到 storage:own，重启不丢） */
    'bridge.markReviewed': { input: { job: string; reviewToken: string }; output: ActionResult }
    /** 移回待审核队列 */
    'bridge.reopenReview': { input: { job: string }; output: ActionResult }
    /** 仅在需要改片/改稿时，原地给原对话发送修改意见 */
    'bridge.sendFeedback': { input: FeedbackInput; output: ActionResult }
    /** 将当前 Orca 消息与提醒全部标为已读 */
    'bridge.markNoticesRead': { input?: { at?: number }; output: ActionResult }
    /** 消掉单条 Orca 消息或提醒（持久化不再重复出现） */
    'bridge.dismissNotice': { input: { id: string }; output: ActionResult }
    /** 一键清空当前所有 Orca 消息与提醒（仅后续新提醒会再出现） */
    'bridge.clearNotices': { input?: { at?: number }; output: ActionResult }
    /** 跳转到一条 Orca 消息/提醒对应的工作区、对话或终端 */
    'bridge.openNoticeTarget': {
      input: {
        id: string
        workspaceId?: string
        workspaceName?: string
        chatId?: string
        terminalId?: string
        originBot?: string
      }
      output: ActionResult
    }
  }
  interface PluginPanelEvents {
    /** 状态变化时由 worker 主动推送给打开的侧边栏 */
    'bridge.updated': BoardSnapshot
  }
}
