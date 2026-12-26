# 任务宝（`kingkk469.cloud-progress`，原「云端任务进度」）

> 派给云端 AI 或渲染机的长任务，最折磨人的从来不是等，而是**压根不知道它有没有开始干、干到哪一步、产出的一堆文件里哪个才是给你看的**。

**`cloud-progress`**（仓库 `kingkk469/orca-cloud-progress`）是一个常驻在 **Orca 右侧边栏 + 右下角状态栏** 的开源原生插件。整体交互**参考了 Claude 的任务分组与步骤提示方式**（可折叠状态分组 + 勾选/进行中步骤清单 + 底部实时状态心跳），并结合自己每天跑云端写稿、视频渲染的实际痛点做了几项实用优化，让所有异步任务在 Orca 里一眼看清、直接验收闭环。

### 实机效果一览

**1. Orca 右侧边栏（参考 Claude 分组与心跳提示，同项目多版本自动合并）**

<p align="center">
  <img src="docs/images/01-orca-sidebar.png" alt="Orca 右侧边栏实机截图" width="420" />
</p>

**2. 单任务详情与配套网页看板（五步进度清单 + 精简关键产出物中文解释 + 折叠版本记录）**

![单任务详情与合并视图实机截图](docs/images/02-board-merged-detail.png)

**3. 点开 HTML / 视频 / 图片 / Markdown，直接在 Orca 内置标签页查看（不跳外部软件）**

![Orca 站内预览 HTML 实机截图](docs/images/03-html-preview.png)

---

## 参考 Claude 提示方式后，重点优化了什么？

1. **五段式实时心跳 + 右下角常驻角标**
   - 保留 Claude 式的极简四分组（「待审核 / 任务卡死，需要帮助 / 进行中 / 已完成」默认折叠历史项）与五步勾选清单，不再只显示静态「已发件」。
   - 实时追踪云端状态：**等接单 → 云端写工程 → 渲染出片（实时耗时）→ 已出片待审核 / 失败红灯**；右下角常驻状态栏随时看进度，点一下或按 `Ctrl+Alt+C`（macOS `Cmd+Alt+C`）呼出侧边栏。
2. **同项目多版本自动合并成 1 张主卡**
   - 同一个项目的首样 v1、首样 v2、全屏无 BGM 版、正式全片、失败重做，不再拆成四五条零散卡片，自动合并为 1 张项目主卡（例如 `· 4版`）。
   - 最新全片正在跑时，主卡实时盯最新进度，同时把最近已出片的首样挂在下方随时可看；全部历史版本收进底部折叠区。
3. **关键产出物只留 2~3 件，全部配大白话中文说明**
   - 自动过滤 `.log`、`.json`、`SHA256SUMS`、缩略缓存和重复 `.mp4`，不再对着一串看不懂的英文文件名找半天。
   - 直接标清是什么、用来干嘛：例如「**首样视频成片**（竖屏 1080×1920 · 15.7秒，点一下直接播放审看）」「**分镜画面总览图**（12 格关键帧拼图）」「**完整排版预览页**」「**公众号后台粘贴版**」。
4. **直接在 Orca 内置标签页里打开，审完即走**
   - 点击 HTML、MP4 视频、图片或 Markdown，直接在 Orca 自己的标签页里预览（同一文件重复点击自动切回已有标签），不用在 Chrome、播放器和文件夹之间来回跳。
   - 满意直接点「**满意·确认已审**」（持久化保存，重启不丢），不满意才展开意见框原地发回原对话，或一键「**跳到原项目/对话**」。
5. **v1.1.0 新增：底部「Orca 消息与提醒」聚合栏（免新增权限）**
   - 针对左下角弹窗一闪而过、回头找不到内容的问题，在「已完成 / 空闲」下方新增可折叠聚合栏，集中显示：
     - **工作区状态变化**（复用已有 `workspace:read`）：等审批/输入、刚跑完、新增未读，状态恢复后自动消掉过时提醒；
     - **Orca 收件箱消息**（`orca orchestration inbox`）：事项提醒/追问、子任务完成（白名单目录内的报告可直接点开）、交接与代理消息，支持展开全文；
     - **定时任务记录**（`orca automations runs`）：每日自动化执行状态与失败异常。
   - 支持**单条 `×` 瞬时消掉**（本地乐观更新 + 内存缓存推送，零 CLI/HTTP 阻塞）、**全部已读** 与 **一键清空**（持久化过滤，仅之后的新提醒会再出现）。
   - *边界说明*：Orca Host API 1.10 暂未开放临时弹窗（toast）的原始历史列表接口，因此聚合上述官方只读来源，且保持免重授权（`needsReconsent: false`）。

---

## 快速安装与体验（内置演示模式）

> 插件内置**演示模式**：即使本机还没搭云端任务服务，安装后也能立刻看到完整的分组、心跳、版本合并和产出物效果。

### 方式一：直接从 GitHub 安装到 Orca

```bash
# 1. 先执行安装，Orca 会列出该插件申请的权限清单与专属授权指纹（此时尚未写入任何文件）
orca plugin install https://github.com/kingkk469/orca-cloud-progress

# 2. 确认权限无误后，按上一步提示带上 --approve <fingerprint> 完成安装并启用
orca plugin install https://github.com/kingkk469/orca-cloud-progress --approve <fingerprint>
```

> 也可直接使用简写：`orca plugin install kingkk469/orca-cloud-progress`。本插件**已正式收录至 Orca 官方社区插件目录**：[https://www.onorca.dev/plugins/kingkk469.cloud-progress](https://www.onorca.dev/plugins/kingkk469.cloud-progress)，也可在 Orca **Settings → Plugins** 中直接搜索安装（最新版源码标签 `v1.1.0`）。

### 方式二：本地开发调试

```bash
git clone https://github.com/kingkk469/orca-cloud-progress.git
cd orca-cloud-progress

# 生成类型定义、校验、跑单测
orca plugin types .
orca plugin validate .
orca plugin test .
orca plugin check .

# 热加载到本机 Orca（按提示加 --approve <fingerprint>）
orca plugin dev load .
```

安装完成后，按 `Ctrl+Alt+C`（macOS：`Cmd+Alt+C`）或点击 Orca 右下角状态栏「**任务宝**」即可打开右侧边栏。

---

## 接入你自己的云端 / 异步任务流

在 Orca 插件设置（Settings → 任务宝）里，支持两种方式接入你自己的异步流水线（Claude Cloud、Codex、GitHub Actions、Remotion、ComfyUI 等均可）：

1. **实时 HTTP 接口（推荐）**：填入 `apiUrl`（默认 `http://127.0.0.1:7790/api/board`），返回包含 `cards` 或 `jobs` 的 JSON；如果同服务提供 `/preview/<相对路径>` 与 `/view?p=<相对路径>`，插件会自动在 Orca 内置标签页打开 HTML / MP4 / 图片 / Markdown。
2. **纯本地 JSON 账本**：填入 `jobsPath`（指向任意本地 `jobs.json`），插件会自动监听文件变更并渲染全部视图。完整字段示例见 [`examples/sample-jobs.json`](examples/sample-jobs.json)。

### 插件配置项

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `apiUrl` | `http://127.0.0.1:7790/api/board` | 本地实时看板 JSON 接口地址 |
| `jobsPath` | 空 | 离线或纯文件模式下的 `jobs.json` 路径 |
| `allowedRoot` | 当前用户主目录 | 允许打开文件的安全白名单根目录（防路径穿越与软链逃逸） |
| `demoMode` | `true` | 未连接本地服务时是否展示内置演示数据 |
| `showCompleted` | `true` | 是否在列表底部显示折叠的「已完成 / 空闲」分组 |
| `notifyOnReady` | `false` | 新成品进入「待审核」时是否弹出桌面通知 |

---

## License

[MIT](LICENSE)
