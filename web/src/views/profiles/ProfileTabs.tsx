import {
  AlertCircle, ChartNoAxesCombined, Check, Logs, RotateCw, Settings2, ShieldCheck, SlidersHorizontal, Video,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

import type { LogEntry } from "../../../../src/ui/monitor/types";
import { AccessSettings } from "../config/AccessSettings";
import { AdvancedSettings } from "../config/AdvancedSettings";
import type { SettingsTab } from "../config/draft";
import { MeetingSettings } from "../config/MeetingSettings";
import { RunSettings } from "../config/RunSettings";
import type { useConfig } from "../config/useConfig";
import { LogPanel } from "../monitor/LogPanel";
import { OverviewPanel } from "../monitor/OverviewPanel";

export type ProfileTab = "overview" | "general" | "meeting" | "access" | "advanced" | "logs";

const tabs: { value: ProfileTab; label: string; Icon: typeof ChartNoAxesCombined }[] = [
  { value: "overview", label: "概览", Icon: ChartNoAxesCombined },
  { value: "general", label: "常规设置", Icon: Settings2 },
  { value: "meeting", label: "会议", Icon: Video },
  { value: "access", label: "访问控制", Icon: ShieldCheck },
  { value: "advanced", label: "高级设置", Icon: SlidersHorizontal },
  { value: "logs", label: "日志", Icon: Logs },
];

const tabLabels: Record<SettingsTab, string> = {
  general: "常规设置",
  meeting: "会议",
  advanced: "高级设置",
};

export function ProfileTabs({
  profile,
  tab,
  onTabChange,
  editor,
  runtimeId,
  restarting,
  onReload,
  onRestart,
}: {
  profile: string;
  tab: ProfileTab;
  onTabChange: (tab: ProfileTab) => void;
  editor: ReturnType<typeof useConfig>;
  runtimeId?: string;
  restarting?: boolean;
  onReload: () => void;
  onRestart: () => void;
}) {
  const { cfg, saved, dirty, dirtyInfo, pending, error, submit, change, syncAccess, discard, restartRequired } = editor;
  const [focusedLog, setFocusedLog] = useState<LogEntry>();
  const settings = tab !== "overview" && tab !== "logs";

  // 支持在非弹窗状态下用 Cmd/Ctrl+S 快捷保存未提交的配置更改。
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s") return;
      if (!dirty || pending || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      void submit("save");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dirty, pending, submit]);

  function selectTab(next: ProfileTab) {
    setFocusedLog(undefined);
    onTabChange(next);
  }

  const failure = error && (
    <div role="alert" className="mt-3 flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{error}</span>
      {!cfg && <Button variant="outline" size="sm" onClick={onReload} disabled={!!pending}>重试</Button>}
    </div>
  );

  const saveHint = dirtyInfo.needsRestart
    ? "部分修改需重启后生效"
    : cfg?.live ? "保存后即时生效" : "保存后下次启动生效";
  const otherDirtyTabs = dirtyInfo.tabs.filter((t) => t !== tab);

  return (
    <Tabs value={tab} onValueChange={(value) => selectTab(value as ProfileTab)} className="flex min-h-0 flex-1 flex-col">
      <TabsList aria-label="Profile 工作区" className="h-12 shrink-0 justify-start gap-4 overflow-x-auto sm:justify-start rounded-none border-b bg-transparent p-0 sm:gap-5 lg:gap-8">
        {tabs.map(({ value, label, Icon }) => {
          const hasDraft = dirtyInfo.tabs.includes(value as SettingsTab);
          return (
            <TabsTrigger key={value} value={value}
              className="h-full shrink-0 gap-2 rounded-none border-b-2 border-transparent px-0.5 hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-primary data-[state=active]:shadow-none">
              <Icon className="hidden size-4 sm:block" />
              <span>{label}</span>
              {hasDraft && <span className="size-1.5 rounded-full bg-amber-500" aria-label="有未保存修改" />}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {restartRequired && runtimeId && (
        <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <RotateCw className={cn("size-3.5 shrink-0 text-amber-600", restarting && "animate-spin")} />
            <span>部分已保存的设置需要重启该 Profile 才能生效。</span>
          </div>
          <Button size="sm" variant="outline" className="h-7 border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
            disabled={restarting || !!pending} onClick={onRestart}>
            {restarting ? "重启中…" : "立即重启"}
          </Button>
        </div>
      )}
      <TabsContent value="overview" className="settings-panel">
        <OverviewPanel profile={profile} openLogs={(row) => { setFocusedLog(row); onTabChange("logs"); }} />
      </TabsContent>
      <TabsContent value="logs" className="settings-panel">
        <LogPanel profile={profile} initial={focusedLog} />
      </TabsContent>
      {(settings || dirty) && failure}
      {settings && !cfg && !error && <p className="mt-6 text-sm text-muted-foreground">加载配置中…</p>}
      {settings && cfg && <div className="flex min-h-0 flex-1 flex-col" inert={!!pending}>
        <TabsContent value="general" className="settings-panel">
          <RunSettings cfg={cfg} change={change} />
        </TabsContent>
        <TabsContent value="meeting" className="settings-panel">
          <MeetingSettings
            profile={cfg.profile}
            cfg={cfg.meeting}
            savedEnabled={saved?.meeting.enabled ?? cfg.meeting.enabled}
            live={cfg.live}
            restartRequired={restartRequired}
            onChange={(meeting) => change({ meeting })}
          />
        </TabsContent>
        <TabsContent value="advanced" className="settings-panel">
          <AdvancedSettings cfg={cfg} change={change} dirty={dirty} reload={onReload} />
        </TabsContent>
        <TabsContent value="access" className="settings-panel">
          <AccessSettings cfg={cfg} savedMode={saved?.mode ?? cfg.mode} runtimeId={runtimeId} onChange={syncAccess} />
        </TabsContent>
      </div>}
      {cfg && dirty && (
        <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t bg-amber-50/40 px-1 py-3 sm:py-4">
          <div role="status" className="mr-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
              <span className="size-1.5 rounded-full bg-amber-500" />
              有 {dirtyInfo.count} 项未保存修改
            </span>
            {otherDirtyTabs.length > 0 && (
              <span className="text-muted-foreground">
                （含
                {otherDirtyTabs.map((t, i) => (
                  <span key={t}>
                    {i > 0 && "、"}
                    <button type="button" className="cursor-pointer text-primary underline underline-offset-2"
                      onClick={() => selectTab(t)}>
                      {tabLabels[t]}
                    </button>
                  </span>
                ))}
                ）
              </span>
            )}
            <span className="text-muted-foreground">· {saveHint}</span>
          </div>
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={discard} disabled={!!pending}>
              放弃更改
            </Button>
            <Button onClick={() => void submit("save")} disabled={!!pending}>
              <Check />{pending === "save" ? "保存中…" : "保存更改"}
            </Button>
          </div>
        </footer>
      )}
    </Tabs>
  );
}
