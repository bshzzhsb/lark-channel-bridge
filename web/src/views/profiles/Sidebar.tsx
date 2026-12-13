import { ChevronDown, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import type { AgentKind, ProfileInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

import { AgentIcon } from "./AgentIcon";
import { groupProfiles } from "./navigation";

// 蜂鸟品牌图标：复用 Gemini 四色并采用 useId 隔离渐变 ID，避免侧边栏与抽屉多实例冲突
export function Brand() {
  const id = useId();
  const backWing = `${id}-w1`;
  const tailGlow = `${id}-tg`;
  const foldShadow = `${id}-sh`;
  const frontWing = `${id}-w2`;

  return (
    <div className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
      <svg viewBox="0 0 24 24" className="size-8 shrink-0" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={backWing} x1="7.8" y1="1.4" x2="13.6" y2="9.8" gradientUnits="userSpaceOnUse">
            <stop stopColor="#F94543" />
            <stop offset="0.58" stopColor="#FA7B24" />
            <stop offset="1" stopColor="#FABC12" />
          </linearGradient>
          <linearGradient id={tailGlow} x1="4.8" y1="22" x2="14.2" y2="13.6" gradientUnits="userSpaceOnUse">
            <stop stopColor="#08B962" />
            <stop offset="1" stopColor="#08B962" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={foldShadow} x1="11.5" y1="12.5" x2="14.2" y2="15" gradientUnits="userSpaceOnUse">
            <stop stopColor="#1D4ED8" stopOpacity="0.26" />
            <stop offset="1" stopColor="#1D4ED8" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={frontWing} x1="1.4" y1="4.8" x2="13.5" y2="13.8" gradientUnits="userSpaceOnUse">
            <stop stopColor="#FABC12" />
            <stop offset="0.12" stopColor="#FABC12" />
            <stop offset="0.52" stopColor="#08B962" />
            <stop offset="1" stopColor="#3186FF" />
          </linearGradient>
        </defs>
        <path
          d="M13.5 8.5C12.6 4.9 10.8 2.4 8 1.4C7.6 4.7 8.4 7.8 10.4 10.2L13.5 8.5Z"
          fill={`url(#${backWing})`}
        />
        <path
          d="M22.8 5.6L17.4 6.6C16.5 4.9 14.1 4.9 13 6.7C11.4 9.3 9.5 14.2 4.8 22C9.2 20.7 13.2 17.8 15.7 13.8C17.3 11.2 17.8 9.4 17.2 8L22.8 5.6Z"
          fill="#3186FF"
        />
        <path
          d="M22.8 5.6L17.4 6.6C16.5 4.9 14.1 4.9 13 6.7C11.4 9.3 9.5 14.2 4.8 22C9.2 20.7 13.2 17.8 15.7 13.8C17.3 11.2 17.8 9.4 17.2 8L22.8 5.6Z"
          fill={`url(#${tailGlow})`}
        />
        <path
          d="M13.8 10.4C13.8 12 13 13.4 11.7 14.4C10.6 14.2 9.6 14 8.7 13.6C9.8 14.7 11.1 15.2 12.4 15.1C13.7 14.2 14.5 12.8 14.5 11.2L13.8 10.4Z"
          fill={`url(#${foldShadow})`}
        />
        <path
          d="M13.8 10.4C10.5 6.8 6.4 5 1.4 4.6C3 10 6.8 13.5 11.7 14.4C13 13.4 13.8 12 13.8 10.4Z"
          fill={`url(#${frontWing})`}
        />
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
              <span className="grid size-5 place-items-center"><AgentIcon kind={kind} /></span>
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
