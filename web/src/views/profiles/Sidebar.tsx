import { Asterisk, ChevronDown, Cloud, Orbit, Plus, RefreshCw, SquareTerminal, Triangle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { AgentKind, ProfileInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

import { groupProfiles } from "./navigation";

const icons = {
  claude: <Asterisk className="size-5 text-orange-600" strokeWidth={2.8} />,
  codex: <SquareTerminal className="size-4.5 text-slate-700" />,
  trae: <Triangle className="size-4.5 text-emerald-600" />,
  doubao: <Cloud className="size-4.5 text-sky-600" />,
  agy: <Orbit className="size-4.5 text-violet-600" />,
};

export function Brand() {
  return (
    <div className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
      <svg viewBox="0 0 32 32" className="size-8 text-primary" fill="none" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="currentColor" />
        <path d="M8 21V11m16 10V11M5 14c6 0 6 5 11 5s5-5 11-5M12 18v5m8-5v5"
          stroke="white" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
      Lark Bridge
    </div>
  );
}

interface SidebarProps {
  profiles: ProfileInfo[];
  selected?: ProfileInfo;
  version: string;
  disabled: boolean;
  restarting: boolean;
  onSelect: (name: string) => void;
  onCreate: () => void;
  onRestart: () => void;
}

export function Sidebar({ profiles, selected, version, disabled, restarting, onSelect, onCreate, onRestart }: SidebarProps) {
  const [collapsed, setCollapsed] = useState<Partial<Record<AgentKind, boolean>>>({});
  const online = profiles.filter((p) => p.running).length;
  const revealSelection = useCallback((button: HTMLButtonElement | null) => {
    button?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    if (selected) setCollapsed((state) => ({ ...state, [selected.agentKind]: false }));
  }, [selected?.name, selected?.agentKind]);

  return (
    <aside className="flex h-full min-h-0 flex-col bg-sidebar px-3">
      <div className="px-2 pt-6 pb-7">
        <Brand />
        <Button variant="outline" className="mt-6 w-full shadow-xs" onClick={onCreate} disabled={disabled}>
          <Plus /> 新建 Profile
        </Button>
      </div>
      <h2 className="px-3 pb-2 text-[11px] font-semibold tracking-[.12em] text-muted-foreground">AGENTS</h2>
      <nav aria-label="Agent 列表" className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-4">
        {groupProfiles(profiles).map(({ kind, label, profiles: items }) => (
          <div key={kind}>
            <button
              className="sticky top-0 flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg bg-sidebar px-2 text-sm font-semibold hover:bg-muted"
              aria-expanded={!collapsed[kind]}
              onClick={() => setCollapsed((state) => ({ ...state, [kind]: !state[kind] }))}
            >
              <span className="grid size-5 place-items-center">{icons[kind]}</span>
              {label}
              <span className="ml-auto text-xs font-normal text-muted-foreground">{items.length}</span>
              <ChevronDown className={cn("size-4 text-muted-foreground", collapsed[kind] && "-rotate-90")} />
            </button>
            {!collapsed[kind] && items.map((item) => (
              <button
                key={item.name}
                ref={item.name === selected?.name ? revealSelection : undefined}
                title={item.name}
                aria-current={item.name === selected?.name ? "page" : undefined}
                disabled={disabled}
                onClick={() => onSelect(item.name)}
                className="mt-0.5 flex h-9 w-full scroll-mt-9 cursor-pointer items-center gap-3 rounded-lg pr-3 pl-10 text-sm text-zinc-600 hover:bg-muted aria-[current=page]:bg-selection aria-[current=page]:font-medium aria-[current=page]:text-primary"
              >
                <span className={cn("size-2 shrink-0 rounded-full", item.running ? "bg-success" : "bg-zinc-300")} />
                <span className="truncate">{item.name}</span>
                <span className="sr-only">{item.running ? "在线" : "未运行"}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="border-t py-4">
        <Button variant="ghost" className="w-full justify-start px-3" disabled={!profiles.length || disabled}
          onClick={onRestart} title="仅重启正在运行的后台服务">
          <RefreshCw className={cn(restarting && "animate-spin")} />
          {restarting ? "正在重启…" : "重启所有后台服务"}
        </Button>
        <div className="mt-3 flex items-center justify-between px-3 text-xs text-muted-foreground">
          <span>{version && `v${version}`}</span>
          <span>{online} / {profiles.length} 在线</span>
        </div>
      </div>
    </aside>
  );
}
