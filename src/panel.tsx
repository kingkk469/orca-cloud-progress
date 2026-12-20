import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import type { BoardSnapshot, BridgeCard, StepItem, TaskGroup } from './protocol'

const snapshot = atom<BoardSnapshot | null>(null)
const loading = atom(false)
const busyAction = atom(false)
const searchQuery = atom('')
const feedbackDraft = atom('')
const selectedJob = atom<string | null>('bridge.selectedJob', null, { persist: 'plugin' })
const feedback = atom<{ tone: 'success' | 'danger' | 'neutral'; text: string } | null>(null)

const GROUP_CONFIG: Array<{
  key: TaskGroup
  label: string
  defaultOpen: boolean
  emptyText: string
}> = [
  { key: 'pending_review', label: '待审核', defaultOpen: true, emptyText: '暂无待审核的新成品' },
  { key: 'action_needed', label: '任务卡死，需要帮助', defaultOpen: true, emptyText: '全部正常，当前无异常卡点' },
  { key: 'running', label: '进行中', defaultOpen: true, emptyText: '当前没有正在云端运行的任务' },
  { key: 'completed', label: '已完成 / 空闲', defaultOpen: false, emptyText: '暂无历史完成记录' }
]

async function fetchSnapshot(force = false): Promise<void> {
  set(loading, true)
  try {
    const data = await plugin.request('bridge.snapshot', { force })
    set(snapshot, data)
    if (force) {
      set(feedback, {
        tone: data.error ? 'danger' : 'success',
        text: data.error ? data.error : `已同步最新状态（${data.serviceLabel}）`
      })
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    set(feedback, { tone: 'danger', text: `刷新失败：${reason}` })
  } finally {
    set(loading, false)
  }
}

async function handleOpenPath(targetPath: string, kind: 'dir' | 'file', label?: string): Promise<void> {
  if (!targetPath) {
    set(feedback, { tone: 'neutral', text: '当前为演示数据；连接本地服务后点此直接在 Orca 标签页打开真实文件。' })
    return
  }
  try {
    const res = await plugin.request('bridge.openPath', {
      path: targetPath,
      kind,
      ...(label !== undefined ? { label } : {})
    })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
  } catch (err) {
    set(feedback, { tone: 'danger', text: `打开失败：${err instanceof Error ? err.message : String(err)}` })
  }
}

async function handleOpenUrlInOrca(url: string, title?: string): Promise<void> {
  try {
    const res = await plugin.request('bridge.openUrlInOrca', {
      url,
      ...(title !== undefined ? { title } : {})
    })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
  } catch (err) {
    set(feedback, { tone: 'danger', text: `打开失败：${err instanceof Error ? err.message : String(err)}` })
  }
}

async function handleJumpToOrigin(card: BridgeCard): Promise<void> {
  try {
    const res = await plugin.request('bridge.jumpToOrigin', {
      job: card.job,
      originBot: card.originBot,
      originChat: card.originChat,
      projectDir: card.projectDir,
      mode: card.mode
    })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
  } catch (err) {
    set(feedback, { tone: 'danger', text: `跳转失败：${err instanceof Error ? err.message : String(err)}` })
  }
}

async function handleRetryJob(job: string): Promise<void> {
  set(busyAction, true)
  try {
    const res = await plugin.request('bridge.retryJob', { job })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
    if (res.ok) await fetchSnapshot(false)
  } catch (err) {
    set(feedback, { tone: 'danger', text: `重做失败：${err instanceof Error ? err.message : String(err)}` })
  } finally {
    set(busyAction, false)
  }
}

async function handleMarkReviewed(card: BridgeCard): Promise<void> {
  set(busyAction, true)
  try {
    const res = await plugin.request('bridge.markReviewed', {
      job: card.job,
      reviewToken: card.reviewToken
    })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
    if (res.ok) {
      await fetchSnapshot(false)
      set(selectedJob, null)
    }
  } catch (err) {
    set(feedback, { tone: 'danger', text: `操作失败：${err instanceof Error ? err.message : String(err)}` })
  } finally {
    set(busyAction, false)
  }
}

async function handleReopenReview(card: BridgeCard): Promise<void> {
  set(busyAction, true)
  try {
    const res = await plugin.request('bridge.reopenReview', { job: card.job })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
    if (res.ok) await fetchSnapshot(false)
  } catch (err) {
    set(feedback, { tone: 'danger', text: `操作失败：${err instanceof Error ? err.message : String(err)}` })
  } finally {
    set(busyAction, false)
  }
}

async function handleSendFeedback(card: BridgeCard): Promise<void> {
  const text = read(feedbackDraft).trim()
  if (!text) {
    set(feedback, { tone: 'danger', text: '请先写一句需要修改的地方' })
    return
  }
  set(busyAction, true)
  try {
    const res = await plugin.request('bridge.sendFeedback', {
      job: card.job,
      title: card.title,
      originBot: card.originBot,
      originChat: card.originChat,
      text
    })
    set(feedback, { tone: res.ok ? 'success' : 'danger', text: res.message })
    if (res.ok) set(feedbackDraft, '')
  } catch (err) {
    set(feedback, { tone: 'danger', text: `发送失败：${err instanceof Error ? err.message : String(err)}` })
  } finally {
    set(busyAction, false)
  }
}

function handleOpenExternal(url: string): void {
  void shell.openExternal(url)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('bridge.updated', (next) => {
      set(snapshot, next)
    })
  )
  void fetchSnapshot(false)
}

function iconForGroup(group: TaskGroup): 'check' | 'warning' | 'activity' | 'cloud' {
  if (group === 'pending_review') return 'check'
  if (group === 'action_needed') return 'warning'
  if (group === 'running') return 'activity'
  return 'cloud'
}

function StepRow({ step }: { step: StepItem }) {
  if (step.state === 'done') {
    return (
      <Row gap="xs" align="center">
        <Badge tone="neutral">✓</Badge>
        <Text size="xs" muted>
          {step.label}
        </Text>
      </Row>
    )
  }
  if (step.state === 'active') {
    return (
      <Row gap="xs" align="center">
        <Spinner label={step.label} labelHidden />
        <Text size="xs" weight="semibold">
          {step.label}
        </Text>
      </Row>
    )
  }
  if (step.state === 'failed') {
    return (
      <Box background="danger" border="danger" radius="sm" padding="xs">
        <Row gap="xs" align="center">
          <Badge tone="danger">!</Badge>
          <Text size="xs" tone="danger" weight="semibold">
            {step.label}
          </Text>
        </Row>
      </Box>
    )
  }
  return (
    <Row gap="xs" align="center">
      <Text size="xs" muted>
        ◌
      </Text>
      <Text size="xs" muted>
        {step.label}
      </Text>
    </Row>
  )
}

function TaskDetailView({ card, isBusy }: { card: BridgeCard; isBusy: boolean }) {
  const notice = read(feedback)
  const acting = read(busyAction)
  const draft = read(feedbackDraft)
  const tone =
    card.group === 'pending_review'
      ? 'success'
      : card.group === 'action_needed'
        ? 'danger'
        : card.group === 'running'
          ? 'accent'
          : 'neutral'
  const liveSinceMs = card.liveSince ? Date.parse(card.liveSince) : NaN

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center">
          <Button
            size="xs"
            variant="ghost"
            onPress={() => {
              set(feedbackDraft, '')
              set(selectedJob, null)
            }}
          >
            ‹ 返回
          </Button>
          <Text weight="semibold" size="sm" truncate>
            {card.title}
          </Text>
        </Row>
        <IconButton
          icon="refresh"
          label="刷新"
          size="xs"
          variant="ghost"
          disabled={isBusy}
          onPress={() => fetchSnapshot(true)}
        />
      </Row>

      <Separator />

      {notice ? (
        <Callout tone={notice.tone} icon={notice.tone === 'danger' ? 'warning' : 'check'}>
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{notice.text}</Text>
            <IconButton icon="close" label="关闭提示" size="xs" variant="ghost" onPress={() => set(feedback, null)} />
          </Row>
        </Callout>
      ) : null}

      <Row gap="xs" align="center" wrap>
        <Badge tone={tone}>{card.liveLabel}</Badge>
        <Badge tone="neutral">{card.modeLabel}</Badge>
        {card.versionCount > 1 ? <Badge tone="neutral">已合并 {card.versionCount} 版</Badge> : null}
        <Text size="xs" muted>
          {card.timeText}
        </Text>
      </Row>

      {card.group === 'action_needed' ? (
        <Callout tone="danger" title="任务卡死，需要帮助" icon="warning">
          <Text size="xs">{card.issueText || card.subtitle}</Text>
        </Callout>
      ) : (
        <Box border radius="md" padding="sm" background="muted">
          <Text size="xs">{card.subtitle}</Text>
        </Box>
      )}

      <Row gap="xs" wrap>
        {card.primaryFile ? (
          <Button
            size="xs"
            variant="solid"
            tone={card.group === 'pending_review' ? 'success' : 'neutral'}
            icon={card.mode === 'video' ? 'play' : 'file-text'}
            onPress={() => handleOpenPath(card.primaryFile!, 'file', card.primaryLabel || card.title)}
          >
            {card.primaryLabel || '打开成片'}
          </Button>
        ) : null}
        {card.group === 'pending_review' ? (
          <Button
            size="xs"
            variant="solid"
            tone="neutral"
            icon="check"
            disabled={acting}
            onPress={() => handleMarkReviewed(card)}
          >
            满意·确认已审
          </Button>
        ) : null}
        {card.group === 'completed' && card.stage !== '已自动重派' && card.stage !== '已有新版替代' ? (
          <Button size="xs" variant="outline" disabled={acting} onPress={() => handleReopenReview(card)}>
            移回待审核
          </Button>
        ) : null}
        {card.canJump ? (
          <Button size="xs" variant="outline" tone="accent" icon="link" onPress={() => handleJumpToOrigin(card)}>
            跳到原项目/对话
          </Button>
        ) : null}
        {card.canRetry ? (
          <Button
            size="xs"
            variant="solid"
            tone="danger"
            icon="refresh"
            disabled={acting}
            onPress={() => handleRetryJob(card.job)}
          >
            {acting ? '重派中...' : '立即重做'}
          </Button>
        ) : null}
        {card.openDir ? (
          <Button size="xs" variant="outline" icon="folder" onPress={() => handleOpenPath(card.openDir!, 'dir')}>
            打开目录
          </Button>
        ) : null}
        {card.renderUrl ? (
          <Button size="xs" variant="ghost" icon="open-external" onPress={() => handleOpenExternal(card.renderUrl!)}>
            运行日志
          </Button>
        ) : null}
      </Row>

      {card.files.length > 0 ? (
        <Stack gap="xs">
          <Text size="xs" muted weight="semibold">
            关键产出物（点一下直接在 Orca 内打开）
          </Text>
          {card.filesSourceLabel ? (
            <Text size="xs" muted>
              {card.filesSourceLabel}
            </Text>
          ) : null}
          <Stack gap="xs">
            {card.files.map((f) => (
              <Box key={f.path || f.name} border radius="md" padding="xs" background="card">
                <Row justify="between" align="center" gap="xs">
                  <Stack gap="xs">
                    <Row gap="xs" align="center">
                      <Badge tone={f.ext === 'MP4' ? 'success' : 'neutral'}>{f.ext}</Badge>
                      <Text size="xs" weight="semibold">
                        {f.label || f.name}
                      </Text>
                    </Row>
                    <Text size="xs" muted>
                      {f.desc || f.name}
                    </Text>
                  </Stack>
                  <Button
                    size="xs"
                    variant="outline"
                    icon={f.ext === 'MP4' ? 'play' : 'file-text'}
                    onPress={() => handleOpenPath(f.path, 'file', f.label || f.name)}
                  >
                    打开
                  </Button>
                </Row>
              </Box>
            ))}
          </Stack>
        </Stack>
      ) : null}

      {card.versions.length > 1 ? (
        <Collapsible title={`同项目版本记录（共 ${card.versions.length} 版）`} defaultOpen={false}>
          <Stack gap="xs">
            {card.versions.map((v) => (
              <Box key={v.job} border radius="sm" padding="xs" background="muted">
                <Row justify="between" align="center" gap="xs">
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      {v.isCurrent ? <Badge tone="accent">当前</Badge> : null}
                      <Text size="xs" weight="medium">
                        {v.title}
                      </Text>
                    </Row>
                    <Text size="xs" muted>
                      {[v.liveLabel, v.timeText].filter(Boolean).join(' · ')}
                    </Text>
                  </Stack>
                  {v.primaryFile ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="play"
                      onPress={() => handleOpenPath(v.primaryFile!, 'file', v.title)}
                    >
                      打开
                    </Button>
                  ) : null}
                </Row>
              </Box>
            ))}
          </Stack>
        </Collapsible>
      ) : null}

      {card.canSendFeedback && card.group === 'pending_review' ? (
        <Collapsible title="不满意要改版？直接给原对话提修改意见" defaultOpen={false}>
          <Stack gap="xs">
            <Text size="xs" muted>
              满意直接点上方「满意·确认已审」即可，无需重复上传；只有需要修改时才在这里写意见。
            </Text>
            <Textarea
              label="修改意见"
              labelHidden
              rows={2}
              placeholder="例如：前 3 秒字幕调大一点，重新出一版..."
              value={draft}
              onChange={(v) => set(feedbackDraft, v)}
            />
            <Row justify="end">
              <Button
                size="xs"
                variant="solid"
                tone="accent"
                disabled={acting || !draft.trim()}
                onPress={() => handleSendFeedback(card)}
              >
                发给原对话去改
              </Button>
            </Row>
          </Stack>
        </Collapsible>
      ) : null}

      <Separator />

      <Stack gap="xs">
        <Text size="xs" muted weight="semibold">
          执行进度
        </Text>
        <Stack gap="xs">
          {card.steps.map((step) => (
            <StepRow key={step.id} step={step} />
          ))}
        </Stack>
      </Stack>

      <Separator />

      <Box border={tone} radius="md" padding="xs" background="muted">
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center">
            {card.group === 'running' ? (
              <Spinner label={card.liveLabel} labelHidden />
            ) : (
              <Badge tone={tone}>{card.liveLabel}</Badge>
            )}
            <Text size="xs" weight="semibold">
              {card.group === 'running' ? `${card.liveLabel} · ${card.timeText}` : card.timeText}
            </Text>
          </Row>
          {Number.isFinite(liveSinceMs) ? <RelativeTime at={liveSinceMs} muted /> : null}
        </Row>
      </Box>
    </Stack>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const isBusy = read(loading)
  const query = read(searchQuery)
  const pickedJob = read(selectedJob)
  const notice = read(feedback)

  if (!data) {
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={3}>云端任务进度</Heading>
          <Button size="xs" variant="outline" icon="refresh" disabled={isBusy} onPress={() => fetchSnapshot(true)}>
            刷新
          </Button>
        </Row>
        <Box padding="md" align="center">
          <Spinner label="正在读取云端实时心跳..." />
        </Box>
      </Stack>
    )
  }

  if (pickedJob) {
    const activeCard = data.cards.find(
      (c) => c.job === pickedJob || c.versions.some((v) => v.job === pickedJob)
    )
    if (activeCard) {
      return <TaskDetailView card={activeCard} isBusy={isBusy} />
    }
  }

  const q = query.trim().toLowerCase()
  const filteredCards = q
    ? data.cards.filter((c) =>
        `${c.title} ${c.subtitle} ${c.job} ${c.modeLabel} ${c.versions.map((v) => v.title).join(' ')}`
          .toLowerCase()
          .includes(q)
      )
    : data.cards

  const visibleGroups = GROUP_CONFIG.filter((g) => g.key !== 'completed' || data.showCompleted || Boolean(q))

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center">
          <Badge tone={data.online ? 'success' : data.source === 'demo' ? 'accent' : 'warning'}>
            {data.online ? '实时心跳' : data.source === 'demo' ? '演示模式' : '本地快照'}
          </Badge>
          <Text size="xs" muted truncate>
            {data.cadenceLabel}
          </Text>
        </Row>
        <Row gap="xs" align="center">
          {data.online ? (
            <IconButton
              icon="open-external"
              label="在 Orca 内打开网页看板"
              tooltip="在 Orca 新标签页打开完整看板"
              size="xs"
              variant="ghost"
              onPress={() => handleOpenUrlInOrca('http://127.0.0.1:7790/', '云端进度网页看板')}
            />
          ) : null}
          <IconButton
            icon="refresh"
            label="刷新状态"
            tooltip="立即刷新云端状态"
            size="xs"
            variant="outline"
            disabled={isBusy}
            onPress={() => fetchSnapshot(true)}
          />
        </Row>
      </Row>

      <Input
        label="搜索任务"
        labelHidden
        type="search"
        placeholder="搜索任务名称或状态..."
        value={query}
        onChange={(v) => set(searchQuery, v)}
      />

      {data.error ? (
        <Callout tone="danger" title="状态读取异常" icon="error">
          <Text size="xs">{data.error}</Text>
        </Callout>
      ) : null}

      {notice ? (
        <Callout tone={notice.tone} icon={notice.tone === 'danger' ? 'warning' : 'check'}>
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{notice.text}</Text>
            <IconButton icon="close" label="关闭提示" size="xs" variant="ghost" onPress={() => set(feedback, null)} />
          </Row>
        </Callout>
      ) : null}

      {data.cards.length === 0 && !data.error ? (
        <EmptyState
          icon="cloud"
          title="暂无云端任务"
          description="在插件设置中配置本地看板接口或 jobs.json 路径，即可实时追踪所有异步任务进度。"
        />
      ) : (
        <Stack gap="xs">
          {visibleGroups.map((cfg) => {
            const items = filteredCards.filter((c) => c.group === cfg.key)
            return (
              <Collapsible
                key={cfg.key}
                title={`${cfg.label} · ${items.length}`}
                defaultOpen={q ? true : cfg.defaultOpen}
              >
                {items.length === 0 ? (
                  <Text size="xs" muted>
                    {cfg.emptyText}
                  </Text>
                ) : (
                  <List label={cfg.label}>
                    {items.map((card) => (
                      <ListItem
                        key={card.job}
                        icon={iconForGroup(card.group)}
                        title={`${card.title}${card.versionCount > 1 ? ` · ${card.versionCount}版` : ''}${card.ageBadge ? `  (${card.ageBadge})` : ''}`}
                        description={card.subtitle}
                        onPress={() => set(selectedJob, card.job)}
                      />
                    ))}
                  </List>
                )}
              </Collapsible>
            )
          })}
        </Stack>
      )}
    </Stack>
  )
}
