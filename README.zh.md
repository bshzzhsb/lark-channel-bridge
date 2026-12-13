# lark-channel-bridge

把飞书 / Lark 消息和本地 Claude Code、Codex CLI、TRAE CLI、Doubao CLI 和 Antigravity CLI 打通的轻量 bot。用一条命令启动，扫码绑定 PersonalAgent 应用，然后在飞书里和本机助手对话。

[English README](./README.md)

关于能实现的效果，详情可以阅读[飞书文档](https://larkcommunity.feishu.cn/docx/OaRIdFIRFoLM3xxTmKwcetHqn5e)

## 主要功能

- 在飞书私聊直接发消息，或在群里 `@bot`，把任务转给本机 agent。
- **流式卡片**：文本回复和工具调用实时更新在同一张卡片上。
- **COT 过程消息**：可选先发一条过程消息展示 agent 的阶段性文本和工具调用，再单独发送最终答案。
- **会话延续**：每个聊天、话题或文档评论有自己的会话，不会互相串。
- **排队与消息合并**：短时间连续发送的消息会合并处理；任务运行中收到的普通消息会排队到下一轮，`/new`、`/cd`、`/ws use`、`/stop` 这类命令可以中断当前任务。
- **多工作空间**：用 `/cd` 切换当前项目，用 `/ws` 保存和复用常用项目目录。
- **图片 / 文件**：直接发给 bot，bridge 下载到本地后交给本机 agent 处理。
- **卡片按钮**：`/help`、`/ws list`、`/status` 返回可点击的交互卡片。

## 前置条件

- Node.js **>= 24.0.0**
- 本机至少安装并登录一个 agent：
  - Claude Code：`claude`，安装说明：https://docs.anthropic.com/en/docs/claude-code/quickstart
  - Codex CLI：`codex`，安装说明：https://developers.openai.com/codex/cli
  - TRAE CLI：`traecli`，命令说明：https://docs.trae.cn/cli_command-line-parameters
  - Doubao CLI：[安装 `@bytedance/doubao-cli`](https://www.npmjs.com/package/%40bytedance/doubao-cli) 后运行 `doubao login` 登录。
  - Antigravity CLI：[安装 Antigravity CLI](https://antigravity.google/docs/cli/headless/) 后运行 `agy` 登录。
- 一个飞书 / Lark PersonalAgent 应用。首次启动的扫码向导可以帮你创建并绑定。

## 模型与推理设置

Web 管理后台和飞书 `/config` 共用每个机器人的偏好设置。选择模型后，在飞书点击“刷新所选模型的配置”获取对应的推理强度和速度选项。Web 通过下拉列表选择模型，切换后自动查询可用选项。已保存的自定义 ID 仍会显示。选择默认值可清除覆盖。保存后下一轮生效。列表缓存五分钟，查询 ACP 能力可能会创建一个空会话。刷新失败时，界面会标明缓存数据。保存新的推理强度或速度需要有效的模型配置，过期缓存仅供查看。

| Agent | 运行方式 | 配置来源 |
| --- | --- | --- |
| Codex | `codex app-server` | `model/list`、服务档位和账户额度 |
| Claude Code | Claude Agent SDK 和本机 `claude` | `supportedModels()`，需配置 SDK 支持的凭据 |
| TRAE | `traecli acp serve` | ACP |
| Antigravity | `agy acp` | ACP |
| 豆包 | `doubao acp serve` | ACP |

ACP 优先读取会话配置中的模型选项，兼容旧版 `models.availableModels`。若两者都为空，最多等待 5 秒接收配置更新。仍无列表时可使用 Agent 默认模型。

升级前确认 CLI 支持上述入口。Codex App Server 无法忽略已有的用户配置或规则文件。若 Profile 要求忽略它们且检测到冲突，bridge 会阻止启动。请使用独立的 Codex Home，或审核规则后调整对应的 Profile 设置。

`/doctor` 会显示协议、模型和推理设置。列出模型不等于登录成功。旧会话无法恢复时请使用 `/new`。在飞书聊天中，Agent 主动请求的工具授权由发起人或管理员单次确认，120 秒后自动拒绝。CLI 已允许的操作不会触发审批卡片。没有交互入口的请求默认拒绝。

## 安装

```bash
npm i -g lark-channel-bridge
# 或
pnpm add -g lark-channel-bridge
```

## 首次启动

```bash
lark-channel-bridge run
```

第一次运行会进入扫码向导：

1. 终端渲染二维码。
2. 用飞书 App 扫码。
3. 选择或创建 PersonalAgent 应用。
4. 如果终端提示，选择本次要初始化的 agent。
5. 成功后配置写入 `~/.lark-channel/config.json`。

没有指定项目目录也可以启动。bridge 会创建一个 profile 托管的默认工作目录；启动后在飞书里发送 `/cd <path>` 切到实际项目。

如果已经有 PersonalAgent app，可以在初始化时传 `--app-id` 跳过创建应用流程；命令会提示输入 App Secret。

```bash
lark-channel-bridge run --app-id cli_xxx
# 或直接初始化并启动后台服务
lark-channel-bridge start --app-id cli_xxx
```

Lark 国际版应用可加 `--tenant lark`。

## 后台运行

`run` 适合首次配置和前台调试。确认 bot 能正常收发消息后，先用 `Ctrl-C` 停掉前台进程，再用系统服务常驻后台：

```bash
lark-channel-bridge start
lark-channel-bridge status
lark-channel-bridge stop
```

服务层命令必须先全局安装，不能直接用 `npx`。daemon 的 launchd plist / systemd unit / Windows 任务会记录 bridge CLI 的路径；如果这个路径来自 npm 临时缓存，缓存清掉后 daemon 就起不来。`run` 用 `npx` 单次启动没问题。

服务层命令按 profile 注册，每个 profile 有独立服务：

```bash
lark-channel-bridge start [--profile <name>]
lark-channel-bridge stop [--profile <name>]
lark-channel-bridge restart [--profile <name>]
lark-channel-bridge restart --all
lark-channel-bridge status [--profile <name>]
lark-channel-bridge unregister [--profile <name>]
```

平台映射：
- **macOS**：launchd 用户代理 `ai.lark-channel-bridge.bot.<profile>`
- **Linux**：systemd 用户单元 `lark-channel-bridge.bot.<profile>.service`
- **Windows**：Task Scheduler 任务 `LarkChannelBridge.Bot.<profile>`，launcher 是 `.cmd`

daemon 日志在 `~/.lark-channel/profiles/<profile>/logs/daemon/`。

### 多 profile

bridge 默认使用当前激活的 profile，可以通过 `profile use <name>` 切换。每个 profile 维护独立的应用凭据、会话、工作目录和日志。连接多个 PersonalAgent 应用或分别运行不同 agent 时，可创建多个 profile。

```bash
lark-channel-bridge start --profile claude --agent claude
lark-channel-bridge start --profile codex --agent codex
lark-channel-bridge start --profile trae --agent trae
lark-channel-bridge start --profile doubao --agent doubao
lark-channel-bridge start --profile agy --agent agy
```

例如只重启 Codex bot：

```bash
lark-channel-bridge restart --profile codex
lark-channel-bridge status --profile codex
```

`lark-channel-bridge restart --all` 先逐个重启当前 `LARK_CHANNEL_HOME` 下运行中的后台 Bot，再重启运行中的 Web 控制台。命令会实时打印进度，跳过已停止的服务和前台 `run` 实例。控制台就绪后会打印本机链接和已配置的内网链接，原链接仍可使用。链接包含管理令牌，请勿分享终端输出。任一项失败时仍会继续处理其余服务，最终退出码为 `1`。单独执行 `restart` 或指定 `--profile` 只处理对应 Bot。

### 本地 Web 控制台

```bash
lark-channel-bridge ui start  # 启动或复用后台控制台，打印访问地址
lark-channel-bridge ui restart  # 重启控制台并打印访问地址，机器人继续运行
lark-channel-bridge ui open   # 在浏览器打开已运行的控制台
lark-channel-bridge ui url    # 打印访问地址
lark-channel-bridge ui stop   # 只停止控制台
```

更新或重新构建后，执行 `ui restart` 加载新版本。控制台未运行时会直接启动。`ui restart` 和 `restart --all` 默认沿用运行中控制台的访问令牌和 `--public-origin`，刷新原页面即可。执行 `ui restart --rotate-token`、更改 `--public-origin` 或停止后重新启动都会生成新令牌，旧链接随即失效。此时可执行 `ui open` 打开新地址。

没有 profile 时也可以启动控制台，并通过页面创建第一个 profile。控制台管理当前 `LARK_CHANNEL_HOME` 下的 profile，普通 `run` 和后台 `start` 启动的 bot 都可见，大多数在线修改在下一轮生效。通过页面启动 profile 会创建或复用系统后台服务并启用开机自启，停止后台服务时会关闭自启。关闭控制台后 bot 继续运行。

侧边栏按 Agent 类型列出 Profile。选择一个 Profile 即可查看运行状态、启动或停止机器人，并切换「概览」「常规设置」「会议」「访问控制」「日志」标签页。页面选择不会改变 CLI 默认 Profile。窄屏下点击左上角菜单打开侧边栏。

「常规设置」和「会议」共用一份草稿，切换标签页时保留修改。切换 Profile 前请先保存。会议智能体开关需重启后生效，访问控制规则会直接保存。点击侧边栏底部的「重启所有后台服务」可批量重启正在运行的后台服务并查看结果。

- 点击 Profile 标题旁的「设为默认」可更改后续命令行启动的默认 Profile。常规设置可调整默认工作目录、执行权限和审批模式。单独绑定的会话目录优先。
- **高级设置**可调整附件数量、大小和缓存限制、停止等待时间及会议轮询间隔。接收附件时清理过期和超额缓存。修改会议轮询间隔或 AGY、Doubao 审批模式后需重启。
- 停止目标 Profile 后，在本机控制台选择「高级设置 → 编辑启动设置」，可切换 Agent、修改可执行文件、Codex 环境和应用凭据。切换 Agent 会重置模型、推理档位和速度。新 App Secret 验证后加密保存。JSON 编辑区支持密钥引用、Profile 和全局提供方及默认来源。请保留隐藏值占位符，避免在 JSON 中填写明文密钥。全局设置会影响所有继承它的 Profile。
- **概览**默认展示当前小时及之前 23 个小时，也可查看含今天在内的 7 天或 30 天。控制台每 15 秒从该 Profile 的本地 SQLite 数据库刷新，离线仍可查看。消息数按批次中的消息条数计算，多条消息可能合并为一次运行。成功率为成功次数除以全部已结束的运行次数，分母包括失败、超时和中断。
- **耗时与用量**仅统计日志中实际记录的数值。平均耗时和 P95 对应 Agent 事件消费阶段，不含排队和最终消息投递。模型优先显示 Agent 返回的值，缺失时使用请求值。旧日志中已脱敏的 Token 数无法恢复，费用和用量取决于 Agent 是否上报。升级后需重启机器人才能写入新字段。
- **日志**每 2 秒读取新增记录，默认从今天和昨天的日志尾部读取，每个文件最多 512 KiB，页面保留最近 1,000 条。可按级别、模块、关键词或 Trace ID 筛选。展开一条记录会暂停滚动，可查看 JSON 或追踪当天同一 Trace 的记录。点击概览中的异常也可跳转。清屏仅清空当前视图，下载会导出当前筛选结果的脱敏 JSONL。分享前请检查自由文本中的业务信息。

每个 Profile 使用独立的 `~/.lark-channel/profiles/<profile>/stats.db`，由 Node.js 24 内置的 SQLite 管理。升级后请重启机器人和控制台。机器人直接写入新事件，启动和看板刷新时会从现有 JSONL 日志增量导入完整记录并去重。统计指标和脱敏异常摘要长期保留，不随日志过期删除。数据库不可用时，看板临时使用剩余日志，统计可能不完整，恢复后自动补录。

#### 内网 HTTPS 访问

控制台固定监听 `http://127.0.0.1:8443`。如需内网访问，请在本机独立部署 HTTPS 反向代理，转发到该地址，保留外部 Host（含端口），设置 `X-Forwarded-Proto: https`，并限制可信来源。证书和代理的启停由外部管理。

```bash
lark-channel-bridge ui restart --public-origin https://192.168.1.10:8188
lark-channel-bridge ui url --network
```

参数仅用于允许指定的外部来源。输出的链接包含管理令牌，请妥善保管。

#### 旧版本迁移

旧版用过 `start --web-ui` 的用户，可以在升级前用旧版本执行 `unregister --web-ui` 清理旧注册。如果已经升级，可以用新版直接清理旧 `supervisor` 服务。如果也有名为 `supervisor` 的 profile，先确认注册的服务执行的是 `run --web-ui` 再清理。

```bash
lark-channel-bridge unregister --profile supervisor
lark-channel-bridge ui start
```

请使用注册旧服务时的系统用户和 `LARK_CHANNEL_HOME`。清理时会停止旧控制台托管的 bot。随后可在新控制台启动这些 profile，或执行 `start --profile <name>`，原配置和会话会继续沿用。仍在运行旧版二进制的 bot 需重启一次才能即时应用设置。若控制台无法确认旧 Windows 任务的归属，用新版执行 `start --profile <name>` 重新注册该任务。

## 命令速查

### 宿主 CLI

```text
lark-channel-bridge run [--profile <name>] [--agent claude|codex|trae|doubao|agy] [--workspace <path>] [-c <config>]
lark-channel-bridge migrate [--profile <name>] [--agent claude|codex|trae]
lark-channel-bridge ps
lark-channel-bridge kill <id|#>
lark-channel-bridge --help
```

`profile use <name>` 会切换后续默认启动使用的 profile。需要同时跑多个 agent bot、连接多套 PersonalAgent 应用，或做脚本化部署时，再使用这些 profile 管理命令：

```bash
lark-channel-bridge profile create claude --agent claude
lark-channel-bridge profile create codex --agent codex
lark-channel-bridge profile create trae --agent trae
lark-channel-bridge profile list
lark-channel-bridge profile use <name>
lark-channel-bridge profile remove <name>
lark-channel-bridge profile remove <name> --purge --yes
lark-channel-bridge profile export <name> [--output ./profile.json] [--force]
lark-channel-bridge profile export <name> --include-secrets --yes
```

`profile remove` 默认归档本地状态，也可以删除当前激活的 profile。若还剩其他 profile，会自动切到下一个；若这是最后一个 profile，会清空 root config，之后可以用同名重新创建。只有加 `--purge --yes` 才会永久删除。`profile export` 默认脱敏 app secret；只有加 `--include-secrets --yes` 才会导出敏感配置。

如果某个 profile 被建成了错误的 agent 类型，先 `stop` 或 `unregister --profile <name>` 清理对应后台服务，再 `profile remove <name>`，然后用正确的 `--agent` 重新创建。

### 飞书内斜杠命令

| 命令 | 作用 |
|---|---|
| `/new`, `/reset` | 清空当前会话 |
| `/cd <path>` | 切换工作目录并重置会话 |
| `/ws list` | 列出命名工作空间 |
| `/ws save <name>` | 把当前工作目录保存为命名工作空间 |
| `/ws use <name>` | 切换到命名工作空间 |
| `/ws remove <name>` | 删除命名工作空间 |
| `/resume` | 恢复同 agent、工作目录、权限模式兼容的历史会话 |
| `/status` | 查看 profile、agent、工作目录、会话、lark-cli 身份和运行状态 |
| `/onboard` | 在群里 @bot，分析群资料和近期消息，启动需要你处理的任务 |
| `/guard [on|off|status]` | 在群里 @bot，开启、关闭或查看自己的守护模式 |
| `/config` | 调整展示偏好、访问控制和 lark-cli 身份策略 |
| `/invite user @某人` | 允许用户私聊使用 bot |
| `/invite admin @某人` | 添加访问控制管理员 |
| `/invite group` | 允许当前群使用 bot |
| `/invite all group` | 允许 bot 所在的所有群使用 |
| `/remove user @某人`, `/remove admin @某人`, `/remove group` | 移除访问控制条目 |
| `/stop` | 停止当前 run，也可点卡片停止按钮 |
| `/timeout [N\|off\|default]` | 设置或清除当前会话的 idle watchdog |
| `/ps` | 列出本机 bridge 进程 |
| `/exit <id\|#>` | 停止指定 bridge 进程 |
| `/reconnect` | 强制 WebSocket 重连 |
| `/doctor [描述]` | 执行低敏诊断 |
| `/help` | 帮助卡片 |

私聊不需要 @。群和话题群默认必须 `@bot`；`@all` 会被忽略。支持的云文档评论里 @bot 就会触发回复。


### 群聊守护模式

在群里发送 `@bot /guard` 开启守护，`@bot /guard off` 关闭，`@bot /guard status` 查看状态。有人 @你时，Bot 在原消息的话题内自动回复，同时 @你和发送者。

`/onboard` 和守护任务遇到信息不足时，会先完成可独立执行的部分，再在最终回复中逐条列出“待补充信息”，每项前 @对应的任务派发者请求补充。无法确定派发者时，该项前直接 @你（`/onboard` 的请求者或对应的被守护成员）。

## 回复展示与 COT

`/config` 可以调整三类展示选项：

- **消息回复方式**：`消息卡片` 流式更新最终回复；`纯文本` 在 run 完成后一次性发送。
- **回复位置**：私聊和普通群可分别选择“对话回复”或“话题回复”；默认私聊对话、普通群话题。话题内始终回复到当前话题，COT 和命令回复使用相同位置。
- **工具调用显示**：控制最终回复卡片 / markdown 中是否展示工具块。
- **COT 过程消息**：默认`简略`，先用 COT 消息展示 agent 的过程文本和工具摘要；`关闭` 只发送最终回复；`详细` 还会展示工具参数和截断后的输出。

开启 COT 后，bridge 会把过程消息和最终答案拆成两条消息。过程消息用于追踪 agent 做了什么；最终答案仍由 agent 原始文本生成，bridge 不做启发式过滤。若 agent 把最终答案也作为普通流式文本输出，COT 过程消息中可能会出现对应片段。

## lark-cli 身份策略

每个 profile 都使用当前 profile 的 lark-cli 目录：`~/.lark-channel/profiles/<profile>/lark-cli`。agent 子进程会收到指向这个目录的 `LARKSUITE_CLI_CONFIG_DIR`，所以一个 profile 里的个人授权不会共享给另一个 profile。

默认策略是 `bot-only`：lark-cli 使用应用 / bot 身份，不访问个人资源。当用户为了日历、邮箱、云盘等个人资源完成授权后，当前 profile 可以切到 `user-default`，保留应用身份，同时允许已授权的用户身份。owner/admin 可以在 `/config` 查看或切换这个策略；`/status` 会用 `lark-cli: app` 或 `lark-cli: user-ready` 展示当前摘要。

## 工作目录

每个 profile 都可以有一个默认工作目录：`workspaces.default`。新建 profile 时可以传 `--workspace <path>` 作为初始目录；没传时 bridge 会创建一个 profile 托管的默认工作目录。

下面只是 profile 里的字段片段，不要整段覆盖 `config.json`；请改对应 profile 下的 `workspaces` 字段。

```json
{
  "workspaces": {
    "default": "/Users/me/.lark-channel-workspaces/claude/default"
  }
}
```

bridge 会检查所选目录存在、是目录，并且不是 `/`、Home 根、系统目录或临时目录根这类范围过大的位置。工作目录只是 agent run 的当前目录，不是文件系统 sandbox；agent 实际能访问哪些文件仍取决于本机 agent 进程及其权限模式。

## 权限模式

推荐给用户配置的是 `permissions.defaultAccess` 和 `permissions.maxAccess`。新 profile 默认两项都是 `full`，以保持 bridge 的本地工具、授权流程、文件写入等能力完整可用。如需收紧权限，可以改成 `workspace` 或 `read-only`；收紧后本地工具执行、登录 / 授权流程、文件写入等能力可能受限。

下面只是 profile 里的字段片段，不要整段覆盖 `config.json`；请改对应 profile 下的 `permissions` 字段。

```json
{
  "permissions": {
    "defaultAccess": "full",
    "maxAccess": "full"
  }
}
```

模式映射：

| Bridge access | Claude permission mode | Codex / TRAE sandbox | Doubao / Antigravity permission mode |
|---|---|---|---|
| `full` | `bypassPermissions` | `danger-full-access` | `auto`（默认）或 `default` |
| `workspace` | `acceptEdits` | `workspace-write` | 不支持 |
| `read-only` | `plan` | `read-only` | 不支持 |

旧版 `sandbox` 字段仍可读取。bridge 保存 profile 后，会把该设置迁移为 canonical `permissions`。

## 数据目录

| 路径 | 内容 |
|---|---|
| `~/.lark-channel/config.json` | root config，包含 profiles 和 active profile |
| `~/.lark-channel/active-profile` | 最近选择的 profile |
| `~/.lark-channel/profiles/<profile>/sessions.json` | 会话状态 |
| `~/.lark-channel/profiles/<profile>/sessions.json.catalog.json` | agent-aware 会话索引 |
| `~/.lark-channel/profiles/<profile>/workspaces.json` | 当前和命名工作空间绑定 |
| `~/.lark-channel/profiles/<profile>/secrets.enc` | profile 本地加密 secret |
| `~/.lark-channel/profiles/<profile>/lark-cli/` | 当前 profile 的 lark-cli 目录 |
| `~/.lark-channel/profiles/<profile>/media/` | 附件缓存 |
| `~/.lark-channel/profiles/<profile>/logs/` | 结构化运行日志 |
| `~/.lark-channel/registry/processes.json` | 本机进程注册表 |
| `~/.lark-channel/registry/locks/` | profile lock 和 app lock |

设置 `LARK_CHANNEL_HOME=/path/to/state` 可以迁移整棵本地状态目录。`LARK_CHANNEL_LOG_DAYS` 可以调整日志保留天数。

## 访问控制

**聊天访问默认是私有的：开箱即用时，只有"你"能在私聊和群聊里用这个 bot。** 这里的"你" = 创建 / 拥有这个飞书应用的人（也就是扫码把 bot 建起来的那位）。bot 会自动从飞书查出谁是应用 owner，所以**一个人用聊天入口完全不用配置**——你私聊它、在任意群里 @它都正常工作，其他人的聊天消息会被静默忽略（bot 不会回"你没权限"，免得暴露自己的存在）。云文档评论按文档权限生效，见下文。

想让别的同事或某些群也能用，就把他们加进下面三类名单：

| 名单 | 控制谁 | 加入 | 移除 |
|------|--------|------|------|
| **允许私聊的用户** | 谁可以私聊 bot | `/invite user @某人` | `/remove user @某人` |
| **响应的群** | bot 在哪些群里对**群内所有人**响应 | `/invite group`（当前群）/ `/invite all group`（bot 所在的全部群） | `/remove group`（当前群） |
| **管理员** | 谁能改设置、并能在任意群用 bot | `/invite admin @某人` | `/remove admin @某人` |

> `/invite`、`/remove` 这些命令只有**你（创建者）和管理员**能发。命令里 @ 的是**对方**（不是 @ bot），bot 会自动把 @ 解析成对应的人，你不用手动去找 ID。

### 两种"畅通无阻"的身份

- **你（创建者）**：不受任何名单限制——私聊、任意群、所有命令都能用，而且**永远锁不死自己**：哪怕名单配乱了，回到 bot 私聊发 `/config` 总能进来。在飞书后台把应用 owner 转给别人后，bot 也会自动跟着切换。
- **管理员**：能私聊、能用 `/config` 等管理命令，而且**不受"响应的群"名单限制**——无论群在不在名单里，bot 都会回他们。适合给一起维护 bot 的同事。

### 几种常见配置

- **只给自己用** → 什么都不用做，默认就是。
- **让某个同事能私聊 bot** → `/invite user @他`
- **让某个工作群里所有人都能用** → 在那个群里发 `/invite group`
- **第一次配，想把 bot 已经在的群一次性全开放** → 发 `/invite all group` 一键拉取 bot 所在的全部群加入名单，之后再用 `/remove group` 删掉不想要的
- **再拉个人一起当管理员** → `/invite admin @他`

### 还需要知道的

- 改完**下一条消息**就生效，不用重启。
- **群里默认要先 @bot 才会回**（私聊不用 @）。这是另一个独立开关（`/config` →"群里需要 @ bot"），和上面的名单是两回事。
- 陌生人发消息一律静默丢弃，不会有任何回复。唯一的例外：有人在一个还没开放的群里 @bot，bot 会回一句友好提示，告诉他可以让管理员发 `/invite group` 开放这个群。
- 云文档评论按文档权限生效：能在支持的文档里评论并 @bot 的人可以触发回复。

### 高级：直接改配置文件

不想在飞书里点的话，`/invite`、`/config` 背后写的是 `~/.lark-channel/config.json` 中对应 profile 的 `access` 字段。空白名单表示这个名单没人，不表示所有人都能用。下面只是 profile 里的字段片段，不要整段覆盖 `config.json`：

```json
{
  "schemaVersion": 2,
  "profiles": {
    "claude": {
      "agentKind": "claude",
      "access": {
        "allowedUsers": ["ou_xxxxxxxxxxxxx"],
        "allowedChats": ["oc_xxxxxxxxxxxxx"],
        "admins": ["ou_xxxxxxxxxxxxx"],
        "requireMentionInGroup": true
      }
    }
  }
}
```

`allowedUsers` / `admins` 填用户 `open_id`，`allowedChats` 填群 `chat_id`。手动找 ID 最简单的办法：让对方给 bot 发条消息（群里就 @ 它一下），然后看当前 profile 的日志：

```bash
grep '"event":"enter"' ~/.lark-channel/profiles/<profile>/logs/bridge-$(date +%Y%m%d).jsonl | tail -5
```

每行都带 `chatId`（群 / 私聊 ID）和 `senderId`（用户 `open_id`）。手改完后**重启 bridge**，或在允许的 admin 上下文里发 `/reconnect` 让它生效。日常调整还是 `/invite` / `/config` 更省事，直接改文件主要用于部署脚本预填。

## 云文档评论

云文档评论不再需要单独绑定工作目录或维护文档白名单。支持的文档评论里 @bot 后，bridge 会在同一个评论线程里回复。评论运行复用文档级 session key；没有记录过文档 cwd 时回退到用户 home 目录。

## 常见问题

**bot 没反应 / agent 不回复**。先确认本机 CLI 已登录且工作目录仍然存在。发 `/status` 看当前配置，或用 `/doctor` 诊断 agent。用 `/new` 可以开启新会话。

**agent 子进程假死（卡片停在最后一帧不动）**：支持 idle 探活。agent 一段时间没输出就会被 SIGTERM kill，卡片末尾会标出自动终止原因。默认关闭。开启方式：`/config` 设全局值（分钟），或 `/timeout 10` 只对当前会话生效；`/timeout off` 关掉当前会话的探活；`/timeout default` 清掉会话覆盖，回退到全局设置。

**图片发过去 agent 说看不到**：升级到最新版，0.1.0 之前的版本有文件名去重 bug。

## Agent 提示词

源码中的提示词按场景存放在 `src/prompts/*.json`。每轮都会发送 `system.json` 的核心规则。普通聊天按需加入 `im.json` 的群聊、引用和卡片说明。仅当个人模式下的有效身份策略为 `user-default` 时，私聊才会附带 OAuth 操作步骤。Agent 不应自行修改身份策略。

`guard.json` 和 `onboard.json` 共用 `task-report.json` 的汇报格式。云文档评论、会议和诊断分别使用 `comment.json`、`meeting.json` 和 `doctor.json`。编辑时保留 `{{变量名}}` 占位符。模板在构建时打包，修改后运行 `pnpm build` 并重启使用该构建的 bridge。

## 测试与 CI

本地检查：

```bash
pnpm test
pnpm typecheck
pnpm build
```

`pnpm test` 包含 unit、integration 和 process-level adapter 测试。CI 在 macOS、Ubuntu、Windows 上执行 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm typecheck` 和 `pnpm build`。

## 可选：遥测（Telemetry）

默认情况下 bridge **不上报任何数据**：没有指标、没有日志离开你的机器，也不引入任何遥测依赖。下面这个钩子在你主动开启前完全是空操作。

想接自己的监控时，用环境变量指向一个 default export（或导出 `createAdapter`）`AdapterFactory` 的模块：

```bash
LARK_CHANNEL_TELEMETRY_MODULE=your-telemetry-package lark-channel-bridge start
```

该模块会收到每一条 `log.*` 事件，以及错误 / 指标钩子，转发到任何你想要的地方。接口从包根导出：

```ts
import type { AdapterFactory, TelemetryAdapter, TelemetryEvent } from 'lark-channel-bridge';

const createAdapter: AdapterFactory = (meta) => ({
  emit(event) {/* 上报事件 */},
  recordError(err, ctx) {/* 上报异常 */},
  recordMetric(name, value, tags) {/* 上报指标 */},
  flush(timeoutMs) {/* 冲刷缓冲事件 */},
});
export default createAdapter;
```

模块不存在、工厂函数不合法、或者 adapter 抛错，都会降级为空操作——遥测永远不会阻止 bridge 启动，也不会打断日志。

## 许可

[MIT](./LICENSE)

<img src="./assets/feedback-group-qr.png" alt="飞书反馈群二维码" width="360">
