import { Input } from "@/components/ui/input";
import type { ConfigView } from "@/lib/types";

import type { SettingsProps } from "./ExecutionSettings";
import { Field } from "./FormFields";
import { StartupDialog } from "./StartupDialog";

const mib = 1024 * 1024;
const limits: [keyof NonNullable<ConfigView["attachments"]>, string, number][] = [
  ["maxCount", "单次附件数量", 1],
  ["maxBytes", "单次总大小（MiB）", mib],
  ["maxFileBytes", "单个文件大小（MiB）", mib],
  ["imageMaxBytes", "单张图片大小（MiB）", mib],
  ["cacheMaxBytes", "缓存容量（MiB）", mib],
  ["cacheTtlMs", "缓存保留时间（小时）", 3600000],
];

export function AdvancedSettings({ cfg, change, dirty, reload }: SettingsProps & {
  dirty: boolean; reload: () => void;
}) {
  const { attachments, meeting } = cfg;
  return (
    <div className="divide-y">
      <section className="settings-section">
        <h2>运行与会议</h2>
        {cfg.agentStopGraceMs !== undefined &&
          <Field label="停止等待时间（毫秒）" hint="等待 100–30000 毫秒后强制结束尚未退出的进程。">
            <Input type="number" min={100} max={30000} value={cfg.agentStopGraceMs || ""}
              onChange={(e) => change({ agentStopGraceMs: Number(e.target.value) })} />
          </Field>}
        <Field label="会议轮询间隔（毫秒）" hint="基础间隔为 1000–60000 毫秒，空闲时自动延长。重启后生效。">
          <Input type="number" min={1000} max={60000} value={meeting.pollIntervalMs || ""}
            onChange={(e) => change({ meeting: { ...meeting, pollIntervalMs: Number(e.target.value) } })} />
        </Field>
      </section>
      {attachments ? <section className="settings-section">
        <h2>附件与缓存</h2>
        <p className="text-xs text-muted-foreground">各项限制同时生效。接收附件时清理过期或超额的缓存，保留本次使用的文件。</p>
        {limits.map(([key, label, unit]) => (
          <Field key={key} label={label}>
            <Input type="number" min={1 / unit} step={unit === 1 ? 1 : "any"} value={attachments[key] / unit || ""}
              onChange={(e) => {
                const size = Number(e.target.value) * unit;
                change({ attachments: { ...attachments, [key]: unit === 1 ? size : Math.round(size) } });
              }} />
          </Field>
        ))}
      </section> : <p className="py-4 text-sm">请重启到新版进程或停止 Profile 后编辑附件和停止等待时间。</p>}
      <section className="settings-section">
        <h2>启动与应用凭据</h2>
        <Field label="Agent、可执行文件与密钥" hint={cfg.live ? "请先停止该 Profile，再从本机控制台编辑。" :
          dirty ? "请先保存或重新加载当前修改。" : "单独保存，下次启动生效。支持 Codex 环境和全局密钥提供方。"}>
          <StartupDialog profile={cfg.profile} disabled={!!cfg.live || dirty} reload={reload} />
        </Field>
      </section>
    </div>
  );
}
