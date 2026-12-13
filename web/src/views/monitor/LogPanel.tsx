import { ChevronRight, Download, Eraser, Pause, Play, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";

import type { LogBatch, LogEntry } from "../../../../src/ui/monitor/types";

type Focus = { date: string; trace?: string; at?: string };
type Line = { id: number; entry: LogEntry; json: string };

function useLogs(profile: string, focus?: Focus) {
  const [rows, setRows] = useState<Line[]>([]);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [limited, setLimited] = useState(false);
  const [reload, setReload] = useState(0);
  const cursor = useRef("");
  const seq = useRef(0);

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    let timer: number;
    async function poll() {
      const params = new URLSearchParams({ profile });
      if (cursor.current) params.set("cursor", cursor.current);
      if (focus) {
        params.set("date", focus.date);
        if (focus.trace) params.set("trace", focus.trace);
        if (focus.at) params.set("at", focus.at);
      }
      try {
        const batch = await apiGet<LogBatch>("/api/logs?" + params);
        if (cancelled) return;
        cursor.current = batch.cursor;
        const incoming = batch.entries.map((entry) => ({ id: ++seq.current, entry, json: JSON.stringify(entry) }));
        if (batch.truncated || seq.current > 1000) setLimited(true);
        if (incoming.length) setRows((prev) => [...prev, ...incoming].slice(-1000));
        setLoaded(true);
        setError("");
      } catch (e) {
        if (!cancelled) setError(String((e as Error).message ?? e));
      } finally {
        // 历史追踪是按天查询的快照，只有实时尾部需要持续读取。
        if (!cancelled && !focus) timer = window.setTimeout(poll, 2000);
      }
    }
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [profile, focus, paused, reload]);

  function clear() {
    // 清屏仅移除浏览器里的行，保留增量游标，绝不删除本地日志。
    setRows([]);
    setLimited(false);
    seq.current = 0;
  }

  return { rows, error, loaded, limited, paused, setPaused, clear, retry: () => setReload((r) => r + 1) };
}

function download(profile: string, rows: Line[]) {
  const blob = new Blob(rows.map((r) => r.json + "\n"), { type: "application/x-ndjson" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${profile}-logs.jsonl`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const levels = {
  info: "bg-blue-50 text-blue-700",
  warn: "bg-amber-50 text-amber-700",
  error: "bg-red-50 text-red-700",
};

function LogLine({ entry, onTrace, onExpand }: { entry: LogEntry; onTrace: () => void; onExpand: () => void }) {
  const { ts, level, phase, event, traceId } = entry;
  const summary = entry.err ?? entry.message ?? entry.terminal ?? entry.reason ?? entry.line ?? entry.code;
  return (
    <details className="group min-w-0 open:bg-zinc-50" onToggle={(e) => { if (e.currentTarget.open) onExpand(); }}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2.5 hover:bg-zinc-50 sm:gap-x-3 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90" />
        <time className="text-muted-foreground" title={ts}>{ts.slice(5, 19).replace("T", " ")}</time>
        <span className={cn("w-12 rounded py-0.5 text-center text-[11px] font-semibold uppercase", levels[level])}>{level}</span>
        <span className="min-w-0 flex-1 truncate font-medium max-sm:order-last max-sm:basis-full max-sm:pl-5">
          {phase}.{event}
          {summary != null && <span className="ml-3 font-normal text-muted-foreground">{String(summary)}</span>}
        </span>
        {traceId && <span className="max-w-24 truncate text-muted-foreground">{traceId}</span>}
      </summary>
      <div className="px-4 pb-4">
        {traceId && <Button className="mb-2 max-w-full text-primary" variant="outline" size="sm" onClick={onTrace}>
          <span className="truncate">追踪 {traceId}</span>
        </Button>}
        <pre className="whitespace-pre-wrap break-all leading-relaxed">{JSON.stringify(entry, null, 2)}</pre>
      </div>
    </details>
  );
}

function focusFor(row: LogEntry): Focus {
  const date = row.ts.slice(0, 10).replaceAll("-", "");
  return row.traceId ? { date, trace: row.traceId } : { date, at: row.ts };
}

export function LogPanel({ profile, initial }: { profile: string; initial?: LogEntry }) {
  const [focus, setFocus] = useState<Focus | undefined>(() => initial && focusFor(initial));
  return <LogFeed key={JSON.stringify(focus)} profile={profile} focus={focus} setFocus={setFocus} />;
}

function LogFeed({ profile, focus, setFocus }: {
  profile: string;
  focus?: Focus;
  setFocus: (next?: Focus) => void;
}) {
  const { rows, error, loaded, limited, paused, setPaused, clear, retry } = useLogs(profile, focus);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const [phase, setPhase] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const phases = useMemo(() => [...new Set(rows.map((r) => r.entry.phase))].sort(), [rows]);
  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    return rows.filter(({ entry, json }) => (!level || entry.level === level) && (!phase || entry.phase === phase)
      && (!q || json.toLowerCase().includes(q)));
  }, [rows, query, level, phase]);

  useEffect(() => {
    if (!paused && !focus && bottom.current) bottom.current.scrollTop = bottom.current.scrollHeight;
  }, [filtered, paused, focus]);

  const selectStyle = "h-9 min-w-0 cursor-pointer rounded-md border border-input bg-background px-2 text-sm";
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 py-4">
      <div className="flex flex-wrap items-center gap-2">
        {focus ? (
          <Button variant="outline" size="sm" onClick={() => setFocus()} className="mr-auto max-w-full">
            <X /><span className="truncate">{focus.trace ? "Trace " + focus.trace : focus.at} · 返回实时日志</span>
          </Button>
        ) : (
          <>
            <h2 className="mr-auto inline-flex items-center gap-2 font-semibold">
              <span className={cn("size-2 rounded-full", paused || error ? "bg-zinc-400" : "bg-success")} />
              {paused ? "已暂停" : "实时日志"}
            </h2>
            <Button variant="outline" size="sm" onClick={() => setPaused(!paused)}>
              {paused ? <Play /> : <Pause />}{paused ? "继续" : "暂停"}
            </Button>
            <Button variant="outline" size="sm" disabled={!rows.length} onClick={clear}><Eraser />清屏</Button>
          </>
        )}
        <Button variant="outline" size="sm" disabled={!filtered.length} onClick={() => download(profile, filtered)}
          title="下载筛选后的脱敏 JSONL"><Download />下载</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-0 flex-1 max-sm:basis-full">
          <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="pl-9" type="search" aria-label="搜索日志" placeholder="搜索关键词或 Trace ID"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select aria-label="日志级别" className={selectStyle} value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="">全部级别</option>
          {Object.keys(levels).map((key) => <option key={key} value={key}>{key.toUpperCase()}</option>)}
        </select>
        <select aria-label="日志模块" className={cn(selectStyle, "max-w-44")} value={phase} onChange={(e) => setPhase(e.target.value)}>
          <option value="">全部模块</option>
          {phases.map((key) => <option key={key}>{key}</option>)}
        </select>
      </div>
      {error && <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
        {error}<Button variant="outline" size="sm" onClick={retry}><RefreshCw />重试</Button>
      </div>}
      <div className="min-h-28 flex-1 divide-y overflow-auto rounded-lg border font-mono text-xs" ref={bottom}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!focus && el.scrollTop + el.clientHeight < el.scrollHeight - 20) setPaused(true);
        }}>
        {filtered.map(({ id, entry }) => <LogLine key={id} entry={entry} onExpand={() => !focus && setPaused(true)} onTrace={() => setFocus(focusFor(entry))} />)}
        {!filtered.length && !error && <p className="py-14 text-center font-sans text-sm text-muted-foreground">
          {!loaded ? "正在读取日志…" : rows.length ? "没有匹配的记录" : "暂无日志"}
        </p>}
      </div>
      <p className="text-xs text-muted-foreground">
        显示 {filtered.length} / {rows.length} 条{limited && " · 仅保留最近记录"} · {focus ? "当日快照" : "每 2 秒刷新"} · 下载内容已脱敏
      </p>
    </div>
  );
}
