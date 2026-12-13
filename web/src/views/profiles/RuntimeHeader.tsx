import { Play, RotateCw, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { BotInfo, ProfileInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

import { agents } from "./navigation";

function uptime(ms: number) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function RuntimeHeader({ profile, bots, pending, onActivate, onRestart, onToggle }: {
  profile: ProfileInfo;
  bots: BotInfo[];
  pending?: string;
  onActivate: () => void;
  onRestart: () => void;
  onToggle: () => void;
}) {
  const { name, agentKind, running } = profile;
  const label = agents.find((a) => a.kind === agentKind)?.label;

  return (
    <header className="flex items-center gap-3 pt-5 pb-2 md:pt-9 md:pb-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-3">
          <h1 className="truncate text-xl font-semibold tracking-tight md:text-2xl" title={name}>{name}</h1>
          <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium",
            running ? "bg-green-50 text-green-700" : "bg-muted text-muted-foreground")}>
            <span className={cn("size-1.5 rounded-full", running ? "bg-success" : "bg-zinc-400")} />
            {running ? "在线" : "未运行"}
          </span>
        </div>
        <div className="mt-2 max-h-[12dvh] space-y-1 overflow-y-auto text-xs text-muted-foreground sm:text-[13px]">
          {running && bots.length ? bots.map((bot) => (
            <div key={bot.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{label}</span>
              <span className="max-w-full truncate" title={bot.botName}>· {bot.botName || "连接中"}</span>
              <span>· PID {bot.pid}</span>
              <span>· 已运行 {uptime(bot.uptimeMs)}</span>
              <span>· v{bot.version}</span>
            </div>
          )) : <p>{label} · {running ? "正在获取运行信息…" : "启动后将在系统后台运行"}</p>}
        </div>
      </div>
      {profile.active ? <span className="text-xs text-muted-foreground">默认</span> :
        <Button size="sm" variant="ghost" disabled={!!pending} onClick={onActivate}
          title="设为命令行默认启动的 Profile">设为默认</Button>}
      {running && (
        <Button variant="outline" disabled={!!pending} onClick={onRestart}>
          <RotateCw className={pending === "restart" ? "animate-spin" : undefined} />
          {pending === "restart" ? "重启中…" : "重启"}
        </Button>
      )}
      <Button variant={running ? "outline" : "default"} disabled={!!pending} onClick={onToggle}
        className={running ? "hover:border-red-200 hover:bg-red-50 hover:text-destructive" : undefined}>
        {running ? <Square /> : <Play />}
        {pending === "start" ? "启动中…" : pending === "stop" ? "停止中…" : running ? "停止" : "启动"}
      </Button>
    </header>
  );
}
