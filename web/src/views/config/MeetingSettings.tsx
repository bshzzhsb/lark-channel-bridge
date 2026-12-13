import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { apiGet, apiPost } from "@/lib/api";
import type { MeetingConfig, MeetingPreflight, MeetingsView } from "@/lib/types";

import { Field, SelectRow, ToggleRow } from "./FormFields";
import { MeetingPreflightPanel } from "./MeetingPreflightPanel";

// 会议实时状态与配置草稿分离：仅在已生效启用且在线时轮询在会会议，权限预检在配置启用时按需触发。
function useMeetingStatus(profile: string, savedEnabled: boolean, draftEnabled: boolean, liveStatus: boolean) {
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
    if (!draftEnabled && !savedEnabled) return;
    void preflight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, draftEnabled, savedEnabled]);

  useEffect(() => {
    if (!savedEnabled || !liveStatus) {
      setLive(null);
      return;
    }
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, savedEnabled, liveStatus]);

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

export function MeetingSettings({
  profile,
  cfg,
  savedEnabled,
  live: isLive,
  restartRequired,
  onChange,
}: {
  profile: string;
  cfg: MeetingConfig;
  savedEnabled: boolean;
  live: boolean;
  restartRequired: boolean;
  onChange: (next: MeetingConfig) => void;
}) {
  const status = useMeetingStatus(profile, savedEnabled, cfg.enabled, isLive);
  const { pre, checking, preflight } = status;

  const set = <K extends keyof MeetingConfig>(k: K, v: MeetingConfig[K]) => onChange({ ...cfg, [k]: v });

  return (
    <div className="divide-y">
      <section className="settings-section">
        <div className="flex items-center justify-between">
          <h2>会议智能体</h2>
          <Switch aria-label="启用会议智能体" checked={cfg.enabled} onCheckedChange={(v) => set("enabled", v)} />
        </div>
        <div className="space-y-5">
          <p className="text-xs text-muted-foreground">
            让 bot 作为参会人加入飞书会议，读字幕/弹幕并作答。需要应用已开通内测与
            <span className="font-mono"> vc:meeting.bot.join:write</span>。开关变更后需重启该 profile 生效。
          </p>
          {cfg.enabled && !savedEnabled && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              已开启会议智能体（尚未保存）。请先点击底部「保存更改」{isLive ? "并重启该 Profile" : "并启动该 Profile"}，之后即可入会。
            </p>
          )}
          {!cfg.enabled && savedEnabled && isLive && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              已关闭会议智能体（尚未保存）。保存并重启后生效，当前运行中的会议能力仍处于开启状态。
            </p>
          )}
          {cfg.enabled && savedEnabled && restartRequired && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              配置已保存，请先重启该 Profile 使会议设置生效。
            </p>
          )}

          {(cfg.enabled || savedEnabled) && (
            <MeetingPreflightPanel pre={pre} checking={checking} onRecheck={preflight} />
          )}

          {cfg.enabled && <MeetingParamsFields cfg={cfg} set={set} />}
        </div>
      </section>

      {savedEnabled && (
        <section className="settings-section">
          <div>
            <div className="flex items-center gap-2">
              <h2>实时会议</h2>
              <Badge variant="secondary">即时操作</Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">入会、离会立即生效，独立于上方配置草稿。</p>
          </div>
          {isLive ? (
            <ActiveMeetings status={status} />
          ) : (
            <p className="text-xs text-muted-foreground">当前 Profile 未运行，启动后可查看在会会议或输入 9 位会议号加入。</p>
          )}
        </section>
      )}
    </div>
  );
}

function MeetingParamsFields({
  cfg,
  set,
}: {
  cfg: MeetingConfig;
  set: <K extends keyof MeetingConfig>(k: K, v: MeetingConfig[K]) => void;
}) {
  return (
    <>
      <Field label="回答发到哪">
        <SelectRow
          value={cfg.respondIn}
          onChange={(v) => set("respondIn", v as MeetingConfig["respondIn"])}
          options={[["meeting", "会中消息"], ["im", "IM 私聊"], ["both", "两者"]]}
        />
      </Field>
      <Field
        label="会中触发前缀"
        hint="会中弹幕以此开头才会问 agent。@ 加 bot 当前名字始终有效，这里只是额外再认一个前缀。"
      >
        <Input value={cfg.trigger} onChange={(e) => set("trigger", e.target.value)} />
      </Field>
      <Field label="字幕上下文条数（10-2000）">
        <Input
          type="number" min={10} max={2000} value={cfg.transcript.keep}
          onChange={(e) => set("transcript", { ...cfg.transcript, keep: Number(e.target.value) })}
        />
      </Field>
      <Field label="字幕定稿防抖 ms（0=不防抖）">
        <Input
          type="number" min={0} max={30000} value={cfg.transcript.stabilizeMs}
          onChange={(e) => set("transcript", { ...cfg.transcript, stabilizeMs: Number(e.target.value) })}
        />
      </Field>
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
            options={[["origin", "入会来源的聊天（群/私聊）"], ["owner", "bot owner 私聊"]]}
          />
        </Field>
      )}
    </>
  );
}

// 会话列表和推送计数来自在线进程，与尚未保存的会议参数分开显示。
function ActiveMeetings({ status }: { status: ReturnType<typeof useMeetingStatus> }) {
  const { live, joinNo, setJoinNo, busy, join, leave } = status;
  if (!live?.available) return <p className="text-xs text-muted-foreground">{live?.reason ?? "加载中…"}</p>;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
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
