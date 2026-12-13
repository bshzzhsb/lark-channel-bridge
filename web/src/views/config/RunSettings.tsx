import { Input } from "@/components/ui/input";
import type { ConfigView as ConfigData } from "@/lib/types";

import { ExecutionSettings } from "./ExecutionSettings";
import { Field, SelectRow, ToggleRow } from "./FormFields";
import { ModelSettings } from "./ModelSettings";

export function RunSettings({ cfg, change }: {
  cfg: ConfigData;
  change: (patch: Partial<ConfigData>) => void;
}) {
  const set = <K extends keyof ConfigData>(key: K, value: ConfigData[K]) => change({ [key]: value });
  const team = cfg.mode === "team";

  return (
    <div className="divide-y">
      <section className="settings-section">
        <h2>运行模式</h2>
        <Field label="使用范围" hint="团队版允许所有人 @ 机器人，管理命令仍限所有者和管理员使用。">
          <SelectRow value={cfg.mode} onChange={(v) => set("mode", v as ConfigData["mode"])}
            options={[["personal", "个人版（默认）"], ["team", "团队版"]]} />
        </Field>
        <Field label="lark-cli 身份策略" hint={team
          ? "团队版强制使用应用身份，切回个人版后恢复此设置。"
          : "允许用户身份后，机器人可访问已授权的日历、邮箱和云盘等个人资源。"}>
          <SelectRow value={cfg.larkCliIdentity} onChange={(v) => set("larkCliIdentity", v as ConfigData["larkCliIdentity"])}
            options={[["bot-only", "只允许应用身份"], ["user-default", "允许用户身份"]]} />
        </Field>
      </section>

      <ExecutionSettings cfg={cfg} change={change} />
      <ModelSettings cfg={cfg} change={change} />

      <section className="settings-section">
        <h2>消息与回复</h2>
        <Field label="消息回复方式">
          {/* 与飞书配置表单一致，旧卡片显示为消息卡片，未修改时保留原值。 */}
          <SelectRow value={cfg.messageReply === "card" ? "markdown" : cfg.messageReply}
            onChange={(v) => set("messageReply", v as ConfigData["messageReply"])}
            options={[
              ["markdown", "消息卡片（默认）"], ["text", "纯文本"],
            ]} />
        </Field>
        <Field label="私聊回复位置">
          <SelectRow value={cfg.dmReplyPlacement}
            onChange={(v) => set("dmReplyPlacement", v as ConfigData["dmReplyPlacement"])}
            options={[["conversation", "对话回复（默认）"], ["thread", "话题回复"]]} />
        </Field>
        <Field label="普通群回复位置" hint="话题内的消息始终回复到当前话题。">
          <SelectRow value={cfg.groupReplyPlacement}
            onChange={(v) => set("groupReplyPlacement", v as ConfigData["groupReplyPlacement"])}
            options={[["conversation", "对话回复"], ["thread", "话题回复（默认）"]]} />
        </Field>
        <ToggleRow label="群里需要 @ 机器人" checked={cfg.requireMentionInGroup}
          hint="关闭后群内任何消息都会触发回复，需 im:message.group_msg 权限。可在「访问控制」中按群覆盖。"
          onChange={(v) => set("requireMentionInGroup", v)} />
        <ToggleRow label="显示工具调用" hint="展示机器人执行的命令与文件读写过程。"
          checked={cfg.showToolCalls} onChange={(v) => set("showToolCalls", v)} />
        <Field label="COT 过程消息">
          <SelectRow value={cfg.cotMessages} onChange={(v) => set("cotMessages", v as ConfigData["cotMessages"])}
            options={[["off", "关闭"], ["brief", "简略"], ["detailed", "详细"]]} />
        </Field>
      </section>

      <section className="settings-section">
        <h2>运行限制</h2>
        <Field label="并发上限" hint="同时执行的任务数量，范围为 1–50。">
          <Input type="number" min={1} max={50} value={cfg.maxConcurrentRuns}
            onChange={(e) => set("maxConcurrentRuns", Number(e.target.value))} />
        </Field>
        <Field label="空闲超时（分钟）" hint="连续无输出达到设定时间后终止任务，设为 0 关闭探活。">
          <Input type="number" min={0} max={120} value={cfg.runIdleTimeoutMinutes}
            onChange={(e) => set("runIdleTimeoutMinutes", Number(e.target.value))} />
        </Field>
      </section>
    </div>
  );
}
