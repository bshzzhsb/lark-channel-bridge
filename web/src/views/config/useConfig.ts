import { useEffect, useState } from "react";

import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { ConfigView } from "@/lib/types";

import { hasChanges, settingsPayload, syncRuntime } from "./draft";

type Editor = { saved: ConfigView; draft: ConfigView; runtimeId?: string };

export function useConfig(profile?: string, runtimeId?: string) {
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"reload" | "save">();
  const path = profile && `/api/config?profile=${encodeURIComponent(profile)}`;
  const cfg = editor?.draft.profile === profile ? editor?.draft : undefined;
  const dirty = !!(cfg && editor && hasChanges(editor.saved, cfg));
  const restart = editor?.saved.meeting.enabled !== cfg?.meeting.enabled ||
    editor?.saved.meeting.pollIntervalMs !== cfg?.meeting.pollIntervalMs ||
    (["agy", "doubao"] as const).some((kind) => {
      return editor?.saved.permissions?.[kind]?.permissionMode !== cfg?.permissions?.[kind]?.permissionMode;
    });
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
      setEditor((current) => current && hasChanges(current.saved, current.draft)
        ? { ...current, runtimeId, draft: syncRuntime(current.draft, next) }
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

  async function submit(action: "reload" | "save") {
    if (!path || pending || (action === "save" && !cfg)) return;
    if (action === "save" && cfg) {
      const poll = cfg.meeting.pollIntervalMs;
      if (!Number.isInteger(poll) || poll < 1000 || poll > 60000) {
        setError("高级设置中的会议轮询间隔必须为 1000–60000 毫秒的整数");
        return;
      }
    }
    setPending(action);
    try {
      const next = action === "save" && cfg
        ? await apiPost<ConfigView>(path, settingsPayload(cfg, editor?.saved))
        : await apiGet<ConfigView>(path);
      setEditor({ saved: next, draft: next, runtimeId });
      setError("");
      if (action === "save") {
        toast.success(restart
          ? "已保存，部分设置需重启后生效"
          : next.live ? "已保存，立即生效" : "已保存，下次启动生效");
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setPending(undefined);
    }
  }

  return { cfg, dirty, error, pending, change, submit, restart };
}
