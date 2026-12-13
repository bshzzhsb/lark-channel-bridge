# lark-channel-bridge

A lightweight bot that bridges Feishu / Lark messenger with local Claude Code, Codex CLI, TRAE CLI, Doubao CLI, and Antigravity CLI. Run one command, scan a QR code to bind a PersonalAgent app, and talk to your local agent from chat.

[中文 README](./README.zh.md)

For a product walkthrough, see the [Feishu document](https://larkcommunity.feishu.cn/docx/OaRIdFIRFoLM3xxTmKwcetHqn5e).

## What it does

- Forwards Feishu / Lark messages to your local agent. Send a DM directly, or `@bot` in a group.
- **Streaming card**: text replies and tool calls update on one Lark card in real time.
- **COT process messages**: optionally send a process message with agent progress text and tool calls, then send the final answer separately.
- **Session continuity**: each chat, topic, or document comment thread keeps its own session.
- **Queueing and batching**: messages sent in quick succession are handled together; messages sent during a run are queued for the next turn, while commands like `/new`, `/cd`, `/ws use`, and `/stop` can interrupt the current task.
- **Multiple workspaces**: use `/cd` to switch the current project, and `/ws` to save and reuse common project directories.
- **Images and files**: send them to the bot directly, and the bridge downloads them locally for the agent.
- **Interactive cards**: `/help`, `/ws list`, and `/status` return cards with clickable buttons.

## Prerequisites

- Node.js **>= 24.0.0**
- At least one local agent installed and logged in:
  - Claude Code: `claude`, see https://docs.anthropic.com/en/docs/claude-code/quickstart
  - Codex CLI: `codex`, see https://developers.openai.com/codex/cli
  - TRAE CLI: `traecli`, see https://docs.trae.cn/cli_command-line-parameters
  - Doubao CLI: run `doubao login` after [installing `@bytedance/doubao-cli`](https://www.npmjs.com/package/%40bytedance/doubao-cli).
  - Antigravity CLI: run `agy` and sign in after [installing Antigravity CLI](https://antigravity.google/docs/cli/headless/).
- A Feishu / Lark **PersonalAgent** app. The first-run QR wizard can create and bind one for you.

## Models and reasoning

The web console and Feishu `/config` share per-profile settings. Select a model, then refresh its options in the Feishu form to see supported reasoning levels and speed settings. The web console refreshes options automatically when you select a model from the dropdown. It preserves previously saved custom IDs. Choose the default to clear an override. Changes apply on the next turn. Discovery is cached for five minutes and may create an empty ACP session. If a refresh fails, the UI labels cached results. Changes to reasoning effort or speed require valid model data. Expired results are for display only.

| Agent | Runtime | Discovery |
| --- | --- | --- |
| Codex | `codex app-server` | `model/list`, service tiers and account limits |
| Claude Code | Claude Agent SDK with local `claude` | `supportedModels()` with SDK-compatible authentication |
| TRAE | `traecli acp serve` | ACP |
| Antigravity | `agy acp` | ACP |
| Doubao | `doubao acp serve` | ACP |

ACP uses the session’s model options or the legacy `models.availableModels` list. If both are empty, the bridge waits up to five seconds for a configuration update. The agent default remains available without a model list.

Check that the installed CLI supports its entry point before upgrading. Codex App Server cannot skip existing user configuration or rules files. The bridge blocks startup when it detects a conflict with the profile’s ignore settings. Use an isolated Codex home or review the rules before changing those settings.

Run `/doctor` to see the protocol, model and effort settings. A model list alone does not verify login. Use `/new` if a legacy session cannot be restored. In chat, the requester or an administrator can grant one-time permission for tool requests. Unanswered requests expire after 120 seconds. Operations already allowed by the CLI do not prompt. Requests without an interactive approval channel are denied.

## Install

```bash
npm i -g lark-channel-bridge
# or
pnpm add -g lark-channel-bridge
```

## First run

```bash
lark-channel-bridge run
```

The first run opens a QR-code wizard:

1. A QR code renders in your terminal.
2. Scan it with the Feishu / Lark app.
3. Pick or create a PersonalAgent app.
4. If prompted, choose which agent to initialize.
5. Config is written to `~/.lark-channel/config.json`.

You do not need to choose a project directory up front. The bridge creates a profile-managed default working directory; after startup, send `/cd <path>` in Feishu / Lark to switch to a real project.

If you already have a PersonalAgent app, pass `--app-id` during initialization to skip app creation. The command prompts for the App Secret.

```bash
lark-channel-bridge run --app-id cli_xxx
# or initialize and start the background service directly
lark-channel-bridge start --app-id cli_xxx
```

For Lark global apps, add `--tenant lark`.

## Background service

Use `run` for first-run setup and foreground debugging. After the bot can send and receive messages, stop the foreground process with `Ctrl-C`, then use an OS-managed service for background operation:

```bash
lark-channel-bridge start
lark-channel-bridge status
lark-channel-bridge stop
```

Install globally before using service commands. The daemon's launchd plist / systemd unit / Windows task records the bridge CLI path; if that path comes from an npm temp cache through `npx`, the daemon can break when the cache is cleaned. `run` is fine through `npx` as a one-shot foreground process.

Service commands install a per-profile service:

```bash
lark-channel-bridge start [--profile <name>]
lark-channel-bridge stop [--profile <name>]
lark-channel-bridge restart [--profile <name>]
lark-channel-bridge restart --all
lark-channel-bridge status [--profile <name>]
lark-channel-bridge unregister [--profile <name>]
```

Platform mapping:
- **macOS**: launchd user agent `ai.lark-channel-bridge.bot.<profile>`
- **Linux**: systemd user unit `lark-channel-bridge.bot.<profile>.service`
- **Windows**: Task Scheduler task `LarkChannelBridge.Bot.<profile>`, launched through a `.cmd` wrapper

Daemon logs are under `~/.lark-channel/profiles/<profile>/logs/daemon/`.

### Multiple profiles

By default, the bridge starts with the currently selected profile. Use `profile use <name>` to change it. Each profile keeps its own app credentials, sessions, working directories, and logs. Use separate profiles to connect multiple PersonalAgent apps or run different agents as separate bots.

```bash
lark-channel-bridge start --profile claude --agent claude
lark-channel-bridge start --profile codex --agent codex
lark-channel-bridge start --profile trae --agent trae
lark-channel-bridge start --profile doubao --agent doubao
lark-channel-bridge start --profile agy --agent agy
```

For example, to restart only the Codex bot:

```bash
lark-channel-bridge restart --profile codex
lark-channel-bridge status --profile codex
```

Use `lark-channel-bridge restart --all` to restart running OS-managed profiles in the current `LARK_CHANNEL_HOME`, then the running web console. It prints progress as it goes and skips stopped services and foreground `run` instances. When the console is ready it prints the local and configured network links. Existing links remain valid. Keep the output private because the links contain the management token. The command continues after failures and exits with code `1` if any restart fails. Plain `restart` and `restart --profile <name>` affect only the selected bot.

### Local web console

```bash
lark-channel-bridge ui start  # Start or reuse the background console and print its URL
lark-channel-bridge ui restart  # Restart the console and print its URL without stopping bots
lark-channel-bridge ui open   # Open the running console in a browser
lark-channel-bridge ui url    # Print the URL
lark-channel-bridge ui stop   # Stop the console independently of the bots
```

Run `ui restart` after an upgrade or rebuild. It starts the console if stopped. Both `ui restart` and `restart --all` preserve a running console’s token and `--public-origin` by default. Refresh your existing tab. Running `ui restart --rotate-token`, changing `--public-origin`, or stopping and starting the console issues a new token and invalidates old links. Run `ui open` to open the new URL.

The console can start before any profiles exist. It manages profiles in the current `LARK_CHANNEL_HOME`, including bots launched with `run` or `start`. Most settings take effect on the next turn. Starting a profile from the console creates or reuses its OS service and enables autostart. Stopping a service-backed profile disables autostart. Bots keep running when the console closes.

Use the profile header to set the CLI default. General settings include the default working directory and execution permissions. Advanced settings include attachment limits, cache retention, process stop grace time and meeting polling. Cache cleanup runs when processing attachments. Restart after changing the polling interval or native AGY or Doubao approval mode.

Stop the profile and use the local console’s advanced startup dialog to change the agent, executable, Codex environment or application credentials. Switching agents resets model, reasoning and speed selections. New App Secrets are validated and encrypted. The JSON fields edit secret references, providers and defaults. Preserve masked values and keep plaintext secrets out of JSON. Global changes apply to all profiles that inherit these settings.

The sidebar groups profiles by agent. Select a profile to view its status, start or stop it, view its overview and logs, or edit its general settings, meetings, or access controls. This selection leaves the CLI default unchanged. On narrow screens, open the sidebar from the menu.

General and meeting settings share a draft across tabs. Save them before switching profiles. Changing the meeting feature switch requires a restart. Access rules are saved immediately. Use the restart-all button at the bottom of the sidebar to restart running background services and review the results.

- **Overview** shows this hour and the previous 23 hours, or the last 7 or 30 calendar days including today. It refreshes every 15 seconds from the profile’s local SQLite database and works when the bot is offline. A batch can contain multiple messages. The success rate divides successful runs by all finished runs, including failures, timeouts, and interruptions.
- **Latency and usage** include only reported samples. Mean and P95 measure Agent event consumption, excluding queue time and final reply delivery. The model name falls back to the requested model when the Agent omits it. Token counts redacted in older logs cannot be recovered. Usage and costs depend on the Agent. Restart bots after upgrading to record the new fields.
- **Logs** polls every two seconds and starts with up to 512 KiB from the end of each of today's and yesterday's files. It keeps the latest 1,000 entries. Filter by level, module, keyword, or trace ID. Expand a row to pause scrolling, inspect JSON, and follow its trace for that day. Recent issues in Overview also link to Logs. Clearing the view leaves local files intact. Downloads contain the filtered, redacted JSONL entries. Review free-form text for sensitive business information before sharing.

Each profile stores statistics in `~/.lark-channel/profiles/<profile>/stats.db` using Node.js 24’s built-in SQLite. Restart the bot and console after upgrading. Startup and dashboard refresh import complete records from existing JSONL files, skipping previously recorded events. The bot writes new events directly. The database retains metrics and redacted issue summaries after log cleanup, with no automatic expiration. If SQLite is unavailable, the dashboard uses remaining logs and may show partial totals until recovery. Previously redacted token counts cannot be recovered.

#### LAN access over HTTPS

The console serves HTTP only on `127.0.0.1:8443`. For LAN access, run your own HTTPS reverse proxy on the same host. Forward to `http://127.0.0.1:8443`, preserve the external Host (including port), set `X-Forwarded-Proto: https`, and restrict access to trusted clients. The proxy manages certificates and runs independently of the console.

```bash
lark-channel-bridge ui restart --public-origin https://192.168.1.10:8188
lark-channel-bridge ui url --network
```

The option only authorizes the specified origin. Protect the printed URL as an administrative credential.

#### Migrating older installations

If you used `start --web-ui` on an older version, run `unregister --web-ui` with that version before upgrading. If you already upgraded, the current CLI can remove the old `supervisor` service directly. If you have a profile named `supervisor`, first check that the registered service runs `run --web-ui`.

```bash
lark-channel-bridge unregister --profile supervisor
lark-channel-bridge ui start
```

Run these commands under the same user and `LARK_CHANNEL_HOME` that you used to register the old service. Unregistering stops any bots still hosted by the old supervisor. Start those profiles again in the new console or with `start --profile <name>` to reuse their existing config and sessions. Restart bots still running the older binary to enable live settings. If the console cannot identify a legacy Windows task, reinstall it with `start --profile <name>` using the current version.

## Commands

### Host CLI

```text
lark-channel-bridge run [--profile <name>] [--agent claude|codex|trae|doubao|agy] [--workspace <path>] [-c <config>]
lark-channel-bridge migrate [--profile <name>] [--agent claude|codex|trae]
lark-channel-bridge ps
lark-channel-bridge kill <id|#>
lark-channel-bridge --help
```

`profile use <name>` changes the profile used by later default starts. Use these profile management commands when running separate agent bots, connecting multiple PersonalAgent apps, or doing scripted deployment:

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

`profile remove` archives local state by default, including the active profile. If other profiles remain, the bridge switches to the next one; if it was the last profile, the root config is cleared so the same name can be created again. `--purge --yes` permanently deletes local state. `profile export` redacts app secrets by default; `--include-secrets --yes` includes sensitive config.

If a profile was created with the wrong agent kind, stop or unregister any matching background service first, then run `profile remove <name>` and recreate it with the intended `--agent`.

### Slash commands inside Feishu / Lark

| Command | Effect |
|---|---|
| `/new`, `/reset` | Clear the current session |
| `/cd <path>` | Switch working directory and reset the session |
| `/ws list` | List named workspaces |
| `/ws save <name>` | Save the current working directory as a named workspace |
| `/ws use <name>` | Switch to a named workspace |
| `/ws remove <name>` | Delete a named workspace |
| `/resume` | Resume compatible history for the same agent, working directory, and permission mode |
| `/status` | Show profile, agent, working directory, session, lark-cli identity, and run state |
| `/onboard` | In a group, mention the bot to review recent context and handle your tasks |
| `/guard [on|off|status]` | Mention the bot in a group to enable, disable, or check your guard mode |
| `/config` | Adjust presentation preferences, access settings, and lark-cli identity policy |
| `/invite user @name` | Allow a user to use the bot in DMs |
| `/invite admin @name` | Add an access-control admin |
| `/invite group` | Allow the current group to use the bot |
| `/invite all group` | Allow all groups the bot has joined |
| `/remove user @name`, `/remove admin @name`, `/remove group` | Remove access entries |
| `/stop` | Stop the current run, including the card stop button |
| `/timeout [N\|off\|default]` | Set or clear the current session idle watchdog |
| `/ps` | List local bridge processes |
| `/exit <id\|#>` | Stop a bridge process |
| `/reconnect` | Force a WebSocket reconnect |
| `/doctor [description]` | Run low-sensitive diagnostics |
| `/help` | Help card |

DMs do not require an @ mention. Groups and topic groups require `@bot` by default; `@all` is ignored. Cloud-doc comments in supported document types run when the bot is mentioned.


### Group guard mode

Send `@bot /guard` in a group to enable guard, `@bot /guard off` to disable it, or `@bot /guard status` to check it. When someone @mentions you, the bot replies in the original message's thread, mentioning both you and the sender.

When `/onboard` or a guard task lacks information, the bot completes what it can independently, then lists the missing information in its final reply with an @mention of the corresponding task assigner before each item. If the assigner cannot be identified, that item @mentions you directly (the `/onboard` requester or the guarded member for that task).

## Reply Display and COT

`/config` controls three presentation settings:

- **Message reply mode**: `message card` streams the final reply; `plain text` sends once after the run finishes.
- **Reply placement**: choose conversation or thread replies independently for DMs and ordinary groups. DMs default to conversation replies; groups default to thread replies. Messages already in a topic stay in that topic, including COT and command replies.
- **Tool-call display**: controls whether tool blocks appear in the final card / markdown reply.
- **COT process message**: defaults to `brief`, which first sends a COT message with agent progress text and tool summaries; `off` sends only the final reply; `detailed` also includes tool args and truncated output.

When COT is enabled, the bridge splits the process view and final answer into two messages. The COT message is for tracing what the agent did; the final answer is still generated from the agent's raw text, without heuristic bridge-side filtering. If an agent emits final-answer text as ordinary stream text, that text can also appear in the COT process message.

## lark-cli identity policy

Each profile uses a profile-local lark-cli directory at `~/.lark-channel/profiles/<profile>/lark-cli`. The agent process receives `LARKSUITE_CLI_CONFIG_DIR` for that directory, so personal authorization in one profile is not shared with another profile.

The default policy is `bot-only`: lark-cli uses the app/bot identity and does not access personal resources. When a user authorizes personal resources such as calendar, mail, or drive, the current profile can switch to `user-default`, which keeps app identity available and also allows the authorized user identity. Owner/admin users can inspect or change this policy in `/config`; `/status` shows the current summary as `lark-cli: app` or `lark-cli: user-ready`.

## Working directories

Each profile may define a default working directory through `workspaces.default`. New profiles may be created with `--workspace <path>`; if omitted, the bridge creates a profile-managed default working directory.

This is a profile-field snippet. Do not replace the whole `config.json` with it; edit the matching profile's `workspaces` field.

```json
{
  "workspaces": {
    "default": "/Users/me/.lark-channel-workspaces/claude/default"
  }
}
```

The bridge checks that a selected directory exists, is a directory, and is not an overly broad location such as `/`, the home root, a system directory, or a temp root. The working directory is only the current directory for an agent run. It is not a filesystem sandbox; actual file access still depends on the local agent process and its permission mode.

## Permission modes

The recommended user-facing profile config is `permissions.defaultAccess` and `permissions.maxAccess`. New profiles default to `full` for both values so the bridge can keep local tools, authorization flows, file writes, and other agent features fully usable. To tighten a profile, set one or both values to `workspace` or `read-only`; stricter modes can limit local tool execution, login/authorization flows, file writes, and similar capabilities.

This is a profile-field snippet. Do not replace the whole `config.json` with it; edit the matching profile's `permissions` field.

```json
{
  "permissions": {
    "defaultAccess": "full",
    "maxAccess": "full"
  }
}
```

Mode mapping:

| Bridge access | Claude permission mode | Codex / TRAE sandbox | Doubao / Antigravity permission mode |
|---|---|---|---|
| `full` | `bypassPermissions` | `danger-full-access` | `auto` (default) or `default` |
| `workspace` | `acceptEdits` | `workspace-write` | Unsupported |
| `read-only` | `plan` | `read-only` | Unsupported |

The legacy `sandbox` field is still readable for old configs. After the bridge saves the profile, it migrates that setting to canonical `permissions`.

## Data directories

| Path | Content |
|---|---|
| `~/.lark-channel/config.json` | Root config with profiles and active profile |
| `~/.lark-channel/active-profile` | Last selected profile |
| `~/.lark-channel/profiles/<profile>/sessions.json` | Session state |
| `~/.lark-channel/profiles/<profile>/sessions.json.catalog.json` | Agent-aware session catalog |
| `~/.lark-channel/profiles/<profile>/workspaces.json` | Current and named workspace bindings |
| `~/.lark-channel/profiles/<profile>/secrets.enc` | Profile-local encrypted secrets |
| `~/.lark-channel/profiles/<profile>/lark-cli/` | Profile-local lark-cli directory |
| `~/.lark-channel/profiles/<profile>/media/` | Attachment cache |
| `~/.lark-channel/profiles/<profile>/logs/` | Structured run logs |
| `~/.lark-channel/registry/processes.json` | Local process registry |
| `~/.lark-channel/registry/locks/` | Profile and app locks |

Set `LARK_CHANNEL_HOME=/path/to/state` to move all local bridge state. `LARK_CHANNEL_LOG_DAYS` overrides log retention.

## Access control

**Chat access is private by default: out of the box, only *you* can use the bot in DMs and groups.** "You" = whoever created / owns the Feishu app (the person who scanned the QR to set it up). The bot figures out who the app owner is automatically from Feishu, so **solo chat use needs zero configuration** — you can DM it and `@`-mention it in any group, and everyone else's chat messages are silently ignored (no "permission denied" reply, which would only confirm the bot exists). Cloud-doc comments are document-scoped; see below.

To let other people or groups in, add them to one of three lists:

| List | Controls | Add | Remove |
|------|----------|-----|--------|
| **Allowed users** | who can DM the bot | `/invite user @them` | `/remove user @them` |
| **Allowed chats** | which groups the bot answers in (for **everyone** in them) | `/invite group` (current group) / `/invite all group` (every group the bot is in) | `/remove group` (current group) |
| **Admins** | who can change settings, and use the bot in any group | `/invite admin @them` | `/remove admin @them` |

> `/invite` and `/remove` can only be run by **you (the creator) and admins**. The `@` in the command points at the *target person* (not the bot) — the bot resolves the mention to their identity, so you never deal with raw IDs.

### Two identities that bypass everything

- **You (the creator)**: subject to no list at all — DMs, any group, every command. You **can never lock yourself out**: even if the lists get messed up, DM the bot and send `/config` to get back in. Transfer the app's ownership in the Feishu console and the bot follows the new owner automatically.
- **Admins**: can DM, run management commands like `/config`, and **bypass the allowed-chats list** — the bot answers them in any group, listed or not. Good for teammates who co-maintain the bot.

### Common setups

- **Just me** → nothing to do; this is the default.
- **Let a teammate DM the bot** → `/invite user @them`
- **Open a work group to everyone in it** → send `/invite group` inside that group
- **First-time setup, onboard every group the bot is already in** → `/invite all group` pulls them all into the list at once; trim with `/remove group` afterwards
- **Add a co-admin** → `/invite admin @them`

### Worth knowing

- Changes take effect on the **next message** — no restart needed.
- **In groups you must `@` the bot first** (DMs don't need it). That's a separate toggle (`/config` → "require @ in groups"), independent of the lists above.
- Strangers get pure silence — no reply at all. The one exception: if someone `@`-mentions the bot in a group that hasn't been opened up, the bot posts a friendly one-liner telling them an admin can run `/invite group` to enable it.
- Cloud-doc comments are document-scoped: anyone who can comment in a supported document and mention the bot can trigger a reply.

### Advanced: editing the config file directly

If you'd rather not do it inside Feishu, `/invite` and `/config` write the matching profile's `access` field in `~/.lark-channel/config.json`. Empty lists mean nobody from that list, not open access. This is a profile-field snippet; do not replace the whole `config.json` with it:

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

`allowedUsers` / `admins` take user `open_id`s; `allowedChats` takes group `chat_id`s. The easiest way to find an ID by hand: have the person message the bot (or `@` it in the group), then check the active profile's log:

```bash
grep '"event":"enter"' ~/.lark-channel/profiles/<profile>/logs/bridge-$(date +%Y%m%d).jsonl | tail -5
```

Each line carries `chatId` (group / DM id) and `senderId` (user `open_id`). After a manual edit, **restart the bridge** or send `/reconnect` from an allowed admin context to apply it. For day-to-day tweaks `/invite` / `/config` are easier; direct edits are mainly for deployment scripts that pre-seed access.

## Cloud-doc comments

Cloud-doc comments do not need a separate workspace binding or document allowlist. In supported document comments, mention the bot and the bridge replies in the same thread. Comment runs reuse the document session key and fall back to the user home directory when no document cwd was previously recorded.

## FAQ

**The bot stays silent or the local CLI never replies.** Check that the CLI is signed in and the working directory still exists. Send `/status` to inspect the profile or `/doctor` to test the agent. Use `/new` to start a fresh session.

**The agent subprocess looks frozen (card stuck on the last frame).** The bridge supports an idle watchdog: if the agent emits nothing for N minutes, the process is killed and the card is annotated with the auto-termination reason. Disabled by default. Enable with `/config` globally, or `/timeout 10` for the current session; `/timeout off` disables it for the session; `/timeout default` clears the session override.

**The agent says it cannot see an image I sent.** Upgrade to the latest version. Releases before 0.1.0 had a filename-dedup bug.

## Agent prompts

Prompt templates live in `src/prompts/*.json` in the source tree. Each turn includes the core rules from `system.json`. Regular chat adds group, quote, and card instructions from `im.json` as needed. Only direct messages in personal mode with the effective `user-default` policy include the OAuth steps. The agent should leave identity policy changes to the profile administrator.

`guard.json` and `onboard.json` share the reporting format in `task-report.json`. Document comments, meetings, and diagnostics use `comment.json`, `meeting.json`, and `doctor.json` respectively. Keep the `{{name}}` placeholders when editing. The build bundles the templates, so run `pnpm build` and restart the bridge using that build after changes.

## Testing and CI

Local checks:

```bash
pnpm test
pnpm typecheck
pnpm build
```

`pnpm test` includes unit, integration, and process-level adapter tests. CI runs on macOS, Ubuntu, and Windows with `pnpm install --frozen-lockfile`, `pnpm test`, `pnpm typecheck`, and `pnpm build`.

## Optional telemetry

By default the bridge reports **nothing**: no metrics, no logs leave your machine, and it pulls in zero telemetry dependencies. The hook below is inert unless you opt in.

To wire up your own monitoring, point an environment variable at a module that default-exports (or exports `createAdapter`) an `AdapterFactory`:

```bash
LARK_CHANNEL_TELEMETRY_MODULE=your-telemetry-package lark-channel-bridge start
```

That module receives every `log.*` event plus error/metric hooks and forwards them wherever you like. The interface is exported from the package root:

```ts
import type { AdapterFactory, TelemetryAdapter, TelemetryEvent } from 'lark-channel-bridge';

const createAdapter: AdapterFactory = (meta) => ({
  emit(event) {/* ship event */},
  recordError(err, ctx) {/* ship exception */},
  recordMetric(name, value, tags) {/* ship metric */},
  flush(timeoutMs) {/* drain buffered events */},
});
export default createAdapter;
```

A missing module, a bad factory, or a throwing adapter all degrade to noop — telemetry can never stop the bridge from starting or break logging.

## License

[MIT](./LICENSE)

<img src="./assets/feedback-group-qr.png" alt="Feedback group QR code" width="360">
