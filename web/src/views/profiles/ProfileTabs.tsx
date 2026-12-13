import { ChartNoAxesCombined, Check, Logs, RefreshCw, Settings2, ShieldCheck, SlidersHorizontal, Video } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import type { LogEntry } from "../../../../src/ui/monitor/types";
import { AccessSettings } from "../config/AccessSettings";
import { AdvancedSettings } from "../config/AdvancedSettings";
import { MeetingSettings } from "../config/MeetingSettings";
import { RunSettings } from "../config/RunSettings";
import type { useConfig } from "../config/useConfig";
import { LogPanel } from "../monitor/LogPanel";
import { OverviewPanel } from "../monitor/OverviewPanel";

const tabs = [
  { value: "overview", label: "概览", Icon: ChartNoAxesCombined },
  { value: "general", label: "常规设置", Icon: Settings2 },
  { value: "meeting", label: "会议", Icon: Video },
  { value: "access", label: "访问控制", Icon: ShieldCheck },
  { value: "advanced", label: "高级设置", Icon: SlidersHorizontal },
  { value: "logs", label: "日志", Icon: Logs },
];

export function ProfileTabs({ profile, editor, runtimeId, onReload }: {
  profile: string;
  editor: ReturnType<typeof useConfig>;
  runtimeId?: string;
  onReload: () => void;
}) {
  const { cfg, dirty, pending, error, submit, change, restart } = editor;
  const [tab, setTab] = useState("overview");
  const [focusedLog, setFocusedLog] = useState<LogEntry>();
  const settings = tab !== "overview" && tab !== "logs";
  const failure = error && (
    <div role="alert" className="flex items-center gap-3 py-3 text-sm text-destructive">
      <span className="min-w-0 truncate" title={error}>{error}</span>
      {!cfg && <Button variant="outline" size="sm" onClick={onReload} disabled={!!pending}>重试</Button>}
    </div>
  );

  const saveHint = restart ? "部分设置需重启后生效" : cfg?.live ? "保存后即时生效" : "保存后下次启动生效";

  return (
    <Tabs value={tab} onValueChange={(value) => { setFocusedLog(undefined); setTab(value); }} className="flex min-h-0 flex-1 flex-col">
      <TabsList aria-label="Profile 工作区" className="h-12 shrink-0 justify-start gap-4 overflow-x-auto sm:justify-start rounded-none border-b bg-transparent p-0 sm:gap-5 lg:gap-8">
        {tabs.map(({ value, label, Icon }) => (
          <TabsTrigger key={value} value={value}
            className="h-full shrink-0 gap-2 rounded-none border-b-2 border-transparent px-0.5 hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-primary data-[state=active]:shadow-none">
            <Icon className="hidden size-4 sm:block" />{label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="overview" className="settings-panel">
        <OverviewPanel profile={profile} openLogs={(row) => { setFocusedLog(row); setTab("logs"); }} />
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
          <MeetingSettings profile={cfg.profile} cfg={cfg.meeting} onChange={(meeting) => change({ meeting })} />
        </TabsContent>
        <TabsContent value="advanced" className="settings-panel">
          <AdvancedSettings cfg={cfg} change={change} dirty={dirty} reload={onReload} />
        </TabsContent>
        <TabsContent value="access" className="settings-panel">
          <AccessSettings cfg={cfg} runtimeId={runtimeId} onChange={(access) => change({ access })} />
        </TabsContent>
      </div>}
      {cfg && (settings || dirty) && <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t py-3 sm:py-4">
        <div role="status" className="mr-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {dirty && <span className="inline-flex items-center gap-1.5 text-amber-700">
            <span className="size-1.5 rounded-full bg-amber-500" />有未保存的修改
          </span>}
          <span>{tab === "access" && !dirty ? "访问规则直接保存" : saveHint}</span>
        </div>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onClick={onReload} disabled={!!pending}>
            <RefreshCw className={pending === "reload" ? "animate-spin" : ""} />重新加载
          </Button>
          <Button onClick={() => void submit("save")} disabled={!!pending || !dirty}>
            <Check />{pending === "save" ? "保存中…" : "保存"}
          </Button>
        </div>
      </footer>}
    </Tabs>
  );
}
