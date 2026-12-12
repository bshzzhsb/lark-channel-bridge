import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { ConfigView as ConfigData } from "@/lib/types";

import { Field, SelectRow, ToggleRow } from "./FormFields";
import { ModelSettings } from "./ModelSettings";

export function RunSettings({
  cfg,
  change,
}: {
  cfg: ConfigData;
  change: (patch: Partial<ConfigData>) => void;
}) {
  const set = <K extends keyof ConfigData>(key: K, value: ConfigData[K]) => change({ [key]: value });
  const team = cfg.mode === "team";

  return (
    <>
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>运行模式</CardTitle>
          <Badge variant={cfg.live ? "success" : "secondary"}>{cfg.live ? "即时生效" : "下次启动生效"}</Badge>
        </CardHeader>
        <CardContent className="space-y-3">
          <Field
            label="个人版 / 团队版"
            hint="团队版：任何人 @ 即可使用（不做白名单）；CLI 强制只用应用身份。管理命令仍限 owner/管理员。"
          >
            <SelectRow
              value={cfg.mode}
              onChange={(v) => set("mode", v as ConfigData["mode"])}
              options={[
                ["personal", "个人版（默认）"],
                ["team", "团队版"],
              ]}
            />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>回复与运行</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ModelSettings cfg={cfg} change={change} />
          <Field label="消息回复方式">
            <SelectRow
              value={cfg.messageReply}
              onChange={(v) => set("messageReply", v as ConfigData["messageReply"])}
              options={[
                ["markdown", "消息卡片（默认）"],
                ["text", "纯文本"],
              ]}
            />
          </Field>
          <Field label="私聊回复位置">
            <SelectRow
              value={cfg.dmReplyPlacement}
              onChange={(v) => set("dmReplyPlacement", v as ConfigData["dmReplyPlacement"])}
              options={[
                ["conversation", "对话回复（默认）"],
                ["thread", "话题回复"],
              ]}
            />
          </Field>
          <Field label="普通群回复位置" hint="已在话题内的消息始终回复到当前话题。">
            <SelectRow
              value={cfg.groupReplyPlacement}
              onChange={(v) => set("groupReplyPlacement", v as ConfigData["groupReplyPlacement"])}
              options={[
                ["conversation", "对话回复"],
                ["thread", "话题回复（默认）"],
              ]}
            />
          </Field>
          <ToggleRow
            label="工具调用显示"
            hint="显示 bot 执行的命令与文件读写过程"
            checked={cfg.showToolCalls}
            onChange={(v) => set("showToolCalls", v)}
          />
          <Field label="COT 过程消息">
            <SelectRow
              value={cfg.cotMessages}
              onChange={(v) => set("cotMessages", v as ConfigData["cotMessages"])}
              options={[
                ["off", "关闭"],
                ["brief", "简略"],
                ["detailed", "详细"],
              ]}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="并发上限（1-50）">
              <Input
                type="number"
                min={1}
                max={50}
                value={cfg.maxConcurrentRuns}
                onChange={(e) => set("maxConcurrentRuns", Number(e.target.value))}
              />
            </Field>
            <Field label="探活分钟（0=关闭）">
              <Input
                type="number"
                min={0}
                max={120}
                value={cfg.runIdleTimeoutMinutes}
                onChange={(e) => set("runIdleTimeoutMinutes", Number(e.target.value))}
              />
            </Field>
          </div>
          <ToggleRow
            label="群里需要 @ bot（全局默认）"
            hint="关闭后群里任何消息都会触发（需 im:message.group_msg 权限）。可在下方「允许响应的群」为单个群单独设置，优先级高于此项。"
            checked={cfg.requireMentionInGroup}
            onChange={(v) => set("requireMentionInGroup", v)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>lark-cli 身份策略</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <SelectRow
            value={cfg.larkCliIdentity}
            onChange={(v) => set("larkCliIdentity", v as ConfigData["larkCliIdentity"])}
            options={[
              ["bot-only", "只允许应用身份"],
              ["user-default", "允许用户身份"],
            ]}
          />
          <p className="text-xs text-muted-foreground">
            只允许应用身份：不访问个人资源。允许用户身份：可访问已授权用户的日历/邮箱/云盘等。
          </p>
          {team && (
            <p className="text-xs text-primary">
              ⚠️ 团队版已开启：本项被覆盖为「只允许应用身份」。切回个人版后恢复。
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}
