import { Menu, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import type { ProfileRestartResult } from "@/lib/types";

import { useConfig } from "../config/useConfig";
import { OnboardWizard } from "../OnboardWizard";
import { type ProfileTab, ProfileTabs } from "./ProfileTabs";
import { RuntimeHeader } from "./RuntimeHeader";
import { Sidebar } from "./Sidebar";
import { useFleet } from "./useFleet";

type Destination = { type: "reload" } | { type: "select"; name: string };

const desktop = window.matchMedia("(min-width: 48rem)");

export function Console({ initialProfile }: { initialProfile?: string }) {
  const fleet = useFleet(initialProfile);
  const { profile, profiles, bots, busy, run, setSelected, refresh } = fleet;
  const editor = useConfig(profile?.name, bots[0]?.id);
  const [drawer, setDrawer] = useState(false);
  const [wide, setWide] = useState(desktop.matches);
  const [tab, setTab] = useState<ProfileTab>("overview");
  const [creating, setCreating] = useState(false);
  const [stopTarget, setStopTarget] = useState<string>();
  const [confirmRestartAll, setConfirmRestartAll] = useState(false);
  const [destination, setDestination] = useState<Destination>();
  const disabled = !!(busy || editor.pending);
  const onlineProfiles = profiles?.filter((p) => p.running) ?? [];

  // 切换断点时关闭抽屉，只挂载一份导航，确保当前选项滚动到可见区域。
  useEffect(() => {
    function resize() {
      setDrawer(false);
      setWide(desktop.matches);
    }
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);

  function navigate(target: Destination) {
    setDestination(undefined);
    if (target.type === "reload") void editor.submit("reload");
    else setSelected(target.name);
  }

  function request(target: Destination) {
    setDrawer(false);
    if (target.type === "select" && target.name === profile?.name) return;
    if (editor.dirty) setDestination(target);
    else navigate(target);
  }

  function create() {
    setDrawer(false);
    setCreating(true);
  }

  const sidebar = (
    <Sidebar
      profiles={profiles ?? []}
      selected={profile}
      version={fleet.version}
      disabled={disabled}
      restarting={busy === "restart-all"}
      onSelect={(name) => request({ type: "select", name })}
      onCreate={create}
      onRestart={() => { setDrawer(false); setConfirmRestartAll(true); }}
    />
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      {wide && <div className="w-64 shrink-0 border-r">{sidebar}</div>}
      <main className="flex min-w-0 flex-1 flex-col">
        {!wide && <div className="flex items-center gap-2 border-b px-3 py-2 font-semibold">
          <Dialog open={drawer} onOpenChange={setDrawer}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="打开 Agent 列表"><Menu /></Button>
            </DialogTrigger>
            <DialogContent className="top-0 left-0 block h-dvh max-h-none w-[min(85vw,288px)] translate-x-0 translate-y-0 rounded-none border-0 p-0"
              aria-describedby={undefined}>
              <DialogTitle className="sr-only">Agent 列表</DialogTitle>
              {sidebar}
            </DialogContent>
          </Dialog>
          Lark Bridge
        </div>}
        <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-5 sm:px-8 lg:px-12">
          {fleet.error && (
            <div role="alert" className="flex items-center gap-3 pt-3 text-sm text-destructive">
              <span className="min-w-0 truncate">状态刷新失败：{fleet.error}</span>
              <Button size="sm" variant="outline" onClick={refresh}>重试</Button>
            </div>
          )}
          {profile ? (
            <>
              <RuntimeHeader profile={profile} bots={bots} pending={busy || editor.pending}
                onActivate={() => void run("activate")} onRestart={() => void run("restart")}
                onToggle={() => profile.running ? setStopTarget(profile.name) : void run("start")} />
              <ProfileTabs key={profile.name} profile={profile.name} tab={tab} onTabChange={setTab}
                editor={editor} runtimeId={bots[0]?.id} restarting={busy === "restart"}
                onReload={() => request({ type: "reload" })} onRestart={() => void run("restart")} />
            </>
          ) : !fleet.error && (
            <div className="m-auto space-y-4 text-center text-sm text-muted-foreground">
              <p>{profiles?.length === 0 ? "暂无 Profile" : "正在加载 Agent…"}</p>
              {profiles?.length === 0 && <Button onClick={create}><Plus /> 新建 Profile</Button>}
            </div>
          )}
        </div>
      </main>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogTitle>新建 Profile</DialogTitle>
          <OnboardWizard onCreated={(name) => {
            setCreating(false);
            request({ type: "select", name });
            void refresh();
          }} />
        </DialogContent>
      </Dialog>

      <Dialog open={!!destination} onOpenChange={(open) => !open && setDestination(undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>放弃未保存的修改？</DialogTitle>
            <DialogDescription>
              {destination?.type === "reload" ? "重新加载" : "切换 Profile"}会丢弃所有未保存的设置。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDestination(undefined)}>取消</Button>
            <Button variant="destructive" onClick={() => destination && navigate(destination)}>放弃修改</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmRestartAll} onOpenChange={setConfirmRestartAll}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重启所有后台服务？</DialogTitle>
            <DialogDescription>
              {onlineProfiles.length > 0
                ? `即将依次重启以下 ${onlineProfiles.length} 个在线 Profile（${onlineProfiles.map((p) => p.name).join("、")}）。重启期间对应机器人会短暂离线。`
                : "当前没有在线的 Profile，执行后会跳过未运行的后台服务。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRestartAll(false)}>取消</Button>
            <Button disabled={disabled}
              onClick={() => { setConfirmRestartAll(false); void run("restart-all"); }}>确认全部重启</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!stopTarget} onOpenChange={(open) => !open && setStopTarget(undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>停止 {stopTarget}？</DialogTitle>
            <DialogDescription>将停止该机器人的运行。后台服务也会关闭开机自启，下次可在这里启动。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStopTarget(undefined)}>取消</Button>
            <Button variant="destructive" disabled={disabled || stopTarget !== profile?.name}
              onClick={() => { setStopTarget(undefined); void run("stop"); }}>确认停止</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {fleet.results && <RestartResults results={fleet.results} onClose={() => fleet.setResults(undefined)} />}
    </div>
  );
}

function RestartResults({ results, onClose }: { results: ProfileRestartResult[]; onClose: () => void }) {
  const failed = results.filter((r) => r.status === "failed");
  const count = results.filter((r) => r.status === "restarted").length;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>后台服务重启结果</DialogTitle>
          <DialogDescription>已重启 {count} 个，跳过 {results.length - count - failed.length} 个，失败 {failed.length} 个。</DialogDescription>
        </DialogHeader>
        <ul className="divide-y text-sm">
          {results.map((r) => (
            <li key={r.profile} className="flex flex-wrap justify-between gap-2 py-2">
              <span className="font-medium">{r.profile}</span>
              <span className={r.status === "failed" ? "text-destructive" : "text-muted-foreground"}>
                {r.status === "restarted" ? "已重启" : r.message}
              </span>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
