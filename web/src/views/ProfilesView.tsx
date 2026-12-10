import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { ProfileInfo, ProfileRestartResult } from "@/lib/types";

import { OnboardWizard } from "./OnboardWizard";

export function ProfilesView({ onOpen }: { onOpen: (profile: string) => void }) {
  const [profiles, setProfiles] = useState<ProfileInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [stopTarget, setStopTarget] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [restartResults, setRestartResults] = useState<ProfileRestartResult[] | null>(null);

  const load = () =>
    apiGet<{ profiles: ProfileInfo[] }>("/api/profiles")
      .then((d) => { setProfiles(d.profiles); setError(null); })
      .catch((e) => setError(String(e.message ?? e)));

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  async function start(name: string, e: React.MouseEvent) {
    e.stopPropagation();
    setBusy(name);
    try {
      await apiPost("/api/profiles/start", { profile: name });
      toast.success(`已启动 ${name}`);
      load();
    } catch (err) {
      toast.error(String((err as Error).message ?? err));
    } finally {
      setBusy(null);
    }
  }

  async function confirmStop() {
    if (!stopTarget) return;
    setStopping(true);
    try {
      await apiPost("/api/profiles/stop", { profile: stopTarget });
      toast.success(`已停止 ${stopTarget}`);
      setStopTarget(null);
      await load();
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setStopping(false);
    }
  }

  async function restartAll() {
    setRestarting(true);
    setRestartResults(null);
    try {
      const { results } = await apiPost<{ results: ProfileRestartResult[] }>("/api/profiles/restart-all", {});
      setRestartResults(results);
    } catch (err) {
      toast.error(String((err as Error).message ?? err));
    } finally {
      await load();
      setRestarting(false);
    }
  }

  const failedRestarts = restartResults?.filter((result) => result.status === "failed") ?? [];
  const restartedCount = restartResults?.filter((result) => result.status === "restarted").length ?? 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Profiles</h1>
          <p className="text-sm text-muted-foreground">选择一个 profile 查看运行状态与配置</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!profiles?.length || restarting || stopping || busy !== null}
            title="仅重启正在运行的后台服务"
            onClick={restartAll}
          >
            {restarting ? "正在重启后台 Profile…" : "重启所有后台 Profile"}
          </Button>
          <Button onClick={() => setCreating(true)}>新建 Profile</Button>
        </div>
      </div>
      {error && <p className="text-destructive text-sm">加载失败：{error}</p>}
      {restartResults && (
        <div role="status" className="space-y-1 text-sm">
          <p>
            已重启 {restartedCount} 个 profile，跳过 {restartResults.length - restartedCount - failedRestarts.length} 个，失败 {failedRestarts.length} 个。
          </p>
          {failedRestarts.length > 0 && (
            <ul className="text-destructive">
              {failedRestarts.map((result) => <li key={result.profile}>{result.profile}：{result.message}</li>)}
            </ul>
          )}
        </div>
      )}

      <div className="space-y-2">
        {profiles?.length === 0 && (
          <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
            暂无 profile，点「新建 Profile」开始。
          </p>
        )}
        {profiles?.map((p) => (
          <button
            key={p.name}
            onClick={() => onOpen(p.name)}
            className="flex w-full items-center gap-3 rounded-lg border p-4 text-left transition-colors hover:bg-accent"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-medium">{p.name}</span>
                <Badge variant="secondary">{p.agentKind}</Badge>
                {p.running ? <Badge variant="success">在线</Badge> : <Badge variant="outline">未运行</Badge>}
              </div>
            </div>
            {p.running ? (
              <Button
                variant="destructive"
                size="sm"
                disabled={restarting}
                onClick={(e) => { e.stopPropagation(); setStopTarget(p.name); }}
              >
                停止
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={restarting || busy === p.name} onClick={(e) => start(p.name, e)}>
                {busy === p.name ? "启动中…" : "启动"}
              </Button>
            )}
            <ChevronRight className="text-muted-foreground" />
          </button>
        ))}
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建 Profile</DialogTitle>
          </DialogHeader>
          <OnboardWizard
            onCreated={(name) => {
              setCreating(false);
              load();
              onOpen(name);
            }}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={!!stopTarget} onOpenChange={(o) => !o && setStopTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>停止 {stopTarget}？</DialogTitle>
            <DialogDescription>
              将停止该 profile 的 bot。后台服务也会关闭开机自启，下次可直接在这里启动。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStopTarget(null)} disabled={stopping}>取消</Button>
            <Button variant="destructive" onClick={confirmStop} disabled={stopping}>
              {stopping ? "停止中…" : "确认停止"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
