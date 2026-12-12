import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { ConfigView as ConfigData } from "@/lib/types";

import { AccessSettings } from "./config/AccessSettings";
import { MeetingCard } from "./config/MeetingCard";
import { RunSettings } from "./config/RunSettings";

export function ConfigView({ profile, runtimeId }: { profile: string; runtimeId?: string }) {
  const [cfg, setCfg] = useState<ConfigData | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      const next = await apiGet<ConfigData>(`/api/config?profile=${encodeURIComponent(profile)}`);
      setCfg(next);
      setError(null);
    } catch (err) {
      setError(String((err as Error).message ?? err));
    }
  };

  useEffect(() => {
    let cancelled = false;
    const target = encodeURIComponent(profile);

    void apiGet<ConfigData>(`/api/config?profile=${target}`)
      .then((next) => {
        if (cancelled) return;

        // 同一机器人的运行实例发生变化时，只同步在线状态和即时生效的访问控制。
        setCfg((current) => (current ? { ...current, live: next.live, access: next.access } : next));
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err.message ?? err));
      });

    return () => {
      cancelled = true;
    };
  }, [profile, runtimeId]);

  if (error)
    return (
      <div className="flex items-center gap-3">
        <p className="text-destructive text-sm">加载失败：{error}</p>
        <Button variant="outline" size="sm" onClick={reload}>
          重试
        </Button>
      </div>
    );

  if (!cfg) return <p className="text-muted-foreground text-sm">加载中…</p>;

  function change(patch: Partial<ConfigData>) {
    setCfg((current) => current && { ...current, ...patch });
  }

  async function save() {
    if (!cfg) return;

    setSaving(true);
    try {
      const next = await apiPost<ConfigData>(`/api/config?profile=${encodeURIComponent(profile)}`, {
        mode: cfg.mode,
        meeting: cfg.meeting,
        model: cfg.model,
        reasoningEffort: cfg.reasoningEffort || "",
        agentOptions: cfg.agentOptions ?? {},
        messageReply: cfg.messageReply,
        dmReplyPlacement: cfg.dmReplyPlacement,
        groupReplyPlacement: cfg.groupReplyPlacement,
        showToolCalls: cfg.showToolCalls,
        cotMessages: cfg.cotMessages,
        maxConcurrentRuns: cfg.maxConcurrentRuns,
        runIdleTimeoutMinutes: cfg.runIdleTimeoutMinutes,
        requireMentionInGroup: cfg.requireMentionInGroup,
        larkCliIdentity: cfg.larkCliIdentity,
      });
      setCfg(next);
      toast.success(next.live ? "已保存，立即生效" : "已保存，下次启动该 profile 生效");
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <RunSettings cfg={cfg} change={change} />

      <MeetingCard profile={profile} cfg={cfg.meeting} onChange={(meeting) => change({ meeting })} />

      <AccessSettings cfg={cfg} runtimeId={runtimeId} onChange={(access) => change({ access })} />

      <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background/90 py-3 backdrop-blur">
        <Button variant="outline" onClick={reload} disabled={saving}>
          重新加载
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? "保存中…" : "保存"}
        </Button>
      </div>
    </div>
  );
}
