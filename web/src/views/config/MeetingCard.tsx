import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { apiGet, apiPost } from "@/lib/api";
import type { MeetingConfig, MeetingPreflight, MeetingsView } from "@/lib/types";

import { Field, SelectRow, ToggleRow } from "./FormFields";
import { MeetingPreflightPanel } from "./MeetingPreflightPanel";

// 会议状态独立于设置草稿。开关启用期间轮询实时数据，关闭或切换机器人时清理定时器。
function useMeetingStatus(profile: string, enabled: boolean) {
  const [live, setLive] = useState<MeetingsView | null>(null);
  const [pre, setPre] = useState<MeetingPreflight | null>(null);
  const [checking, setChecking] = useState(false);
  const [joinNo, setJoinNo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    apiGet<MeetingsView>(`/api/meetings?profile=${encodeURIComponent(profile)}`)
      .then(setLive)
      .catch(() => setLive(null));

  async function preflight() {
    setChecking(true);
    try {
      setPre(
        await apiGet<MeetingPreflight>(`/api/meetings/preflight?profile=${encodeURIComponent(profile)}`),
      );
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    void load();
    void preflight();
    // Sessions and push counters move on their own; poll while the card is open.
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, enabled]);

  async function join() {
    const no = joinNo.replace(/\s/g, "");
    if (!/^\d{9}$/.test(no)) {
      toast.error("会议号必须是 9 位数字");
      return;
    }
    setBusy(true);
    try {
      await apiPost("/api/meetings/join", { profile, meetingNo: no });
      setJoinNo("");
      toast.success("已入会");
      await load();
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function leave(meetingId: string) {
    setBusy(true);
    try {
      await apiPost("/api/meetings/leave", { profile, meetingId });
      toast.success("已离会");
      await load();
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return { live, pre, checking, joinNo, setJoinNo, busy, preflight, join, leave };
}

/**
 * In-meeting agent ("智能体入会"). Settings plus a live view of the joined
 * meetings — including whether `vc.bot.*` pushes are actually arriving, which
 * is the one thing that can't be verified from code alone.
 */
export function MeetingCard({
  profile,
  cfg,
  onChange,
}: {
  profile: string;
  cfg: MeetingConfig;
  onChange: (next: MeetingConfig) => void;
}) {
  const status = useMeetingStatus(profile, cfg.enabled);
  const { pre, checking, preflight } = status;

  const set = <K extends keyof MeetingConfig>(k: K, v: MeetingConfig[K]) => onChange({ ...cfg, [k]: v });

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>会议智能体</CardTitle>
        <Switch checked={cfg.enabled} onCheckedChange={(v) => set("enabled", v)} />
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          让 bot 作为参会人加入飞书会议，读字幕/弹幕并作答。需要应用已开通内测与
          <span className="font-mono"> vc:meeting.bot.join:write</span>。开关变更后需重启该 profile 生效。
        </p>

        {cfg.enabled && (
          <>
            <MeetingPreflightPanel pre={pre} checking={checking} onRecheck={preflight} />

            <div className="grid grid-cols-2 gap-4">
              <Field label="回答发到哪">
                <SelectRow
                  value={cfg.respondIn}
                  onChange={(v) => set("respondIn", v as MeetingConfig["respondIn"])}
                  options={[
                    ["meeting", "会中消息"],
                    ["im", "IM 私聊"],
                    ["both", "两者"],
                  ]}
                />
              </Field>
              <Field
                label="会中触发前缀"
                hint="会中弹幕以此开头才会问 agent。@ 加 bot 当前名字始终有效，这里只是额外再认一个前缀。"
              >
                <Input value={cfg.trigger} onChange={(e) => set("trigger", e.target.value)} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="字幕上下文条数（10-2000）">
                <Input
                  type="number"
                  min={10}
                  max={2000}
                  value={cfg.transcript.keep}
                  onChange={(e) => set("transcript", { ...cfg.transcript, keep: Number(e.target.value) })}
                />
              </Field>
              <Field label="字幕定稿防抖 ms（0=不防抖）">
                <Input
                  type="number"
                  min={0}
                  max={30000}
                  value={cfg.transcript.stabilizeMs}
                  onChange={(e) =>
                    set("transcript", { ...cfg.transcript, stabilizeMs: Number(e.target.value) })
                  }
                />
              </Field>
            </div>
            <ToggleRow
              label="被邀请时自动入会"
              hint="依赖 vc.bot.meeting_invited_v1 推送（需在开发者后台订阅）"
              checked={cfg.autoJoinOnInvite}
              onChange={(v) => set("autoJoinOnInvite", v)}
            />
            <ToggleRow
              label="会议结束自动出纪要"
              checked={cfg.summaryOnEnd}
              onChange={(v) => set("summaryOnEnd", v)}
            />
            {cfg.summaryOnEnd && (
              <Field
                label="纪要发到哪"
                hint="所选目标不可用时自动回落到另一个（从控制台入会没有来源聊天；owner 未解析出来时没有私聊），不会丢掉纪要。"
              >
                <SelectRow
                  value={cfg.summaryTarget}
                  onChange={(v) => set("summaryTarget", v as MeetingConfig["summaryTarget"])}
                  options={[
                    ["origin", "入会来源的聊天（群/私聊）"],
                    ["owner", "bot owner 私聊"],
                  ]}
                />
              </Field>
            )}

            <Separator />

            <ActiveMeetings status={status} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

// 会话列表和推送计数来自在线进程，与尚未保存的会议参数分开显示。
function ActiveMeetings({ status }: { status: ReturnType<typeof useMeetingStatus> }) {
  const { live, joinNo, setJoinNo, busy, join, leave } = status;
  if (!live?.available) return <p className="text-xs text-muted-foreground">{live?.reason ?? "加载中…"}</p>;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Label>在会会议（{live.sessions.length}）</Label>
        <Badge
          variant={live.push.hooked ? (live.push.received > 0 ? "success" : "secondary") : "destructive"}
        >
          {live.push.hooked
            ? live.push.received > 0
              ? `推送正常 · ${live.push.received} 条`
              : "推送已挂载 · 未收到"
            : "推送未挂载"}
        </Badge>
      </div>
      {live.push.hooked && live.push.received === 0 && (
        <p className="text-xs text-muted-foreground">
          钩子已装好但还没收到事件。确认开发者后台已用「长连接」模式订阅 vc.bot.*
          三个事件；期间靠轮询兜底，功能可用。
        </p>
      )}
      {!live.push.hooked && live.push.reason && (
        <p className="text-xs text-destructive">{live.push.reason}</p>
      )}
      <div className="divide-y rounded-md border">
        {live.sessions.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">（暂无）</p>}
        {live.sessions.map((s) => (
          <div key={s.meetingId} className="flex items-center gap-2 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">{s.topic ?? s.meetingNo}</div>
              <div className="truncate text-xs text-muted-foreground">
                {s.meetingNo} · {s.source === "push" ? "推送" : "轮询"} · 字幕 {s.transcriptLines} 条 · 参会{" "}
                {s.participants} 人
              </div>
              {/* Which activity types actually arrived — tells apart
                            "nothing was sent" from "sent but unparsed" (`?`). */}
              <div className="truncate text-xs text-muted-foreground">
                收到事件：
                {Object.keys(s.eventCounts).length === 0
                  ? "无"
                  : Object.entries(s.eventCounts)
                      .map(([k, v]) => `${k}×${v}`)
                      .join(" · ")}
              </div>
            </div>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => leave(s.meetingId)}>
              离会
            </Button>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          placeholder="9 位会议号"
          value={joinNo}
          onChange={(e) => setJoinNo(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void join();
          }}
        />
        <Button variant="outline" disabled={busy} onClick={join}>
          入会
        </Button>
      </div>
    </div>
  );
}
