import { useEffect, useState } from "react";

import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { ConfigView } from "@/lib/types";

import { dirtySummary, hasChanges, requiresRestart, settingsPayload, syncRuntime } from "./draft";

type Editor = { saved: ConfigView; draft: ConfigView; runtimeId?: string };

export function useConfig(profile?: string, runtimeId?: string) {
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"reload" | "save">();
  // 记录“已保存但尚未重启生效”的运行实例 ID，重启后 runtimeId 变化即自动消解。
  const [restartPending, setRestartPending] = useState<Record<string, string>>({});
  const path = profile && `/api/config?profile=${encodeURIComponent(profile)}`;
  const saved = editor && editor.saved.profile === profile ? editor.saved : undefined;
  const cfg = editor && editor.draft.profile === profile ? editor.draft : undefined;
  const dirty = !!(cfg && saved && hasChanges(saved, cfg));
  const dirtyInfo = saved && cfg
    ? dirtySummary(saved, cfg)
    : { tabs: [], count: 0, needsRestart: false };
  const restart = dirtyInfo.needsRestart;
  const restartRequired = Boolean(
    profile && runtimeId && cfg?.live && restartPending[profile] === runtimeId,
  );
  const synced = !!cfg && editor?.runtimeId === runtimeId;

  useEffect(() => {
    // 保存或重新加载期间若实例变化，等提交结束后再同步新实例，避免覆盖保存结果。
    if (!path || pending || synced) return;
    let cancelled = false;
    setError("");
    setEditor((current) => current?.draft.profile === profile ? current : undefined);
    void apiGet<ConfigView>(path).then((next) => {
      if (cancelled) return;
      // 启停会改变运行实例，保留当前 Profile 在其他标签页中尚未保存的字段。
      setEditor((current) => current && current.draft.profile === profile && hasChanges(current.saved, current.draft)
        ? {
            ...current,
            runtimeId,
            saved: syncRuntime(current.saved, next),
            draft: syncRuntime(current.draft, next),
          }
        : { saved: next, draft: next, runtimeId });
    }).catch((e) => {
      if (!cancelled) setError(String(e.message ?? e));
    });
    return () => { cancelled = true; };
  }, [path, profile, runtimeId, pending, synced]);

  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  function change(patch: Partial<ConfigView>) {
    setEditor((current) => current && current.draft.profile === profile
      ? { ...current, draft: { ...current.draft, ...patch } }
      : current);
  }

  // 访问控制即时落盘，同时同步 saved 与 draft，避免在别的页签点放弃修改时把规则回滚。
  function syncAccess(access: ConfigView["access"]) {
    setEditor((current) => current && current.draft.profile === profile
      ? {
          ...current,
          saved: { ...current.saved, access },
          draft: { ...current.draft, access },
        }
      : current);
  }

  function discard() {
    setError("");
    setEditor((current) => current && current.draft.profile === profile
      ? { ...current, draft: current.saved }
      : current);
  }

  async function submit(action: "reload" | "save") {
    if (!path || pending || (action === "save" && !cfg)) return;
    if (action === "save" && cfg) {
      const poll = cfg.meeting.pollIntervalMs;
      if (!Number.isInteger(poll) || poll < 1000 || poll > 60000) {
        setError("高级设置中的会议轮询间隔必须为 1000–60000 毫秒的整数");
        return;
      }
    }
    const needRestart = Boolean(action === "save" && saved && cfg && requiresRestart(saved, cfg));
    setPending(action);
    try {
      const next = action === "save" && cfg
        ? await apiPost<ConfigView>(path, settingsPayload(cfg, editor?.saved))
        : await apiGet<ConfigView>(path);
      setEditor({ saved: next, draft: next, runtimeId });
      setError("");
      if (action === "save") {
        if (!next.live) {
          setRestartPending((prev) => {
            if (!(next.profile in prev)) return prev;
            const copy = { ...prev };
            delete copy[next.profile];
            return copy;
          });
        } else if (needRestart && runtimeId) {
          setRestartPending((prev) => ({ ...prev, [next.profile]: runtimeId }));
        }
        toast.success(needRestart && next.live
          ? "已保存，重启该 Profile 后生效"
          : next.live ? "已保存，立即生效" : "已保存，下次启动生效");
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setPending(undefined);
    }
  }

  return {
    cfg, saved, dirty, dirtyInfo, error, pending, change, syncAccess, discard, submit, restart,
    restartRequired,
  };
}
