import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { BotInfo, ProfileInfo, ProfileRestartResult, Status } from "@/lib/types";

import { selectProfile } from "./navigation";

type Action = "activate" | "start" | "stop" | "restart" | "restart-all";

export function useFleet(initialProfile?: string) {
  const [profiles, setProfiles] = useState<ProfileInfo[]>();
  const [bots, setBots] = useState<BotInfo[]>([]);
  const [selected, setSelected] = useState(initialProfile);
  const [version, setVersion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Action>();
  const [results, setResults] = useState<ProfileRestartResult[]>();
  const revision = useRef(0);
  const timer = useRef<number>(undefined);

  // 手动刷新优先于之前发出的轮询。请求失败时保留上次快照，避免误判为离线或丢失草稿。
  const refresh = useCallback(async function loadFleet() {
    window.clearTimeout(timer.current);
    const request = ++revision.current;
    try {
      const [list, runtime] = await Promise.all([
        apiGet<{ profiles: ProfileInfo[] }>("/api/profiles"),
        apiGet<{ bots: BotInfo[] }>("/api/bots"),
      ]);
      if (request !== revision.current) return;
      setProfiles(list.profiles);
      setSelected((name) => selectProfile(list.profiles, name)?.name);
      setBots(runtime.bots);
      setError("");
    } catch (e) {
      if (request === revision.current) setError(String((e as Error).message ?? e));
    } finally {
      // 慢请求结束后再调度，避免连续超时导致每个响应都被当作过期数据。
      if (request === revision.current) timer.current = window.setTimeout(loadFleet, 5000);
    }
  }, []);

  useEffect(() => {
    void apiGet<Status>("/api/status").then((s) => setVersion(s.version)).catch(() => {});
    void refresh();
    return () => {
      window.clearTimeout(timer.current);
      revision.current++;
    };
  }, [refresh]);

  const profile = profiles?.find((p) => p.name === selected);

  async function run(action: Action) {
    if (busy) return;
    if (action !== "restart-all" && !profile) return;
    setBusy(action);
    try {
      if (action === "restart-all") {
        const response = await apiPost<{ results: ProfileRestartResult[] }>("/api/profiles/restart-all", {});
        setResults(response.results);
      } else {
        const name = profile!.name;
        await apiPost(`/api/profiles/${action}`, { profile: name });
        const message =
          action === "activate" ? `已将 ${name} 设为默认 Profile` :
          action === "restart" ? `已重启 ${name}` :
          `已${action === "start" ? "启动" : "停止"} ${name}`;
        toast.success(message);
      }
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      await refresh();
      setBusy(undefined);
    }
  }

  return {
    profiles, profile, version, error, refresh, busy, run, results, setResults, setSelected,
    bots: bots.filter((b) => b.profileName === profile?.name),
  };
}
