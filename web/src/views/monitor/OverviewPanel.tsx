import { Activity, ArrowRight, CheckCircle2, Clock3, Coins, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";

import type { LogEntry, Overview, Period } from "../../../../src/ui/monitor/types";
import { count, Outcomes, Trend } from "./Charts";

const periods = [["24h", "24 小时"], ["7d", "7 天"], ["30d", "30 天"]] as const;
const panel = "flex min-w-0 flex-col rounded-xl border p-4 sm:p-5";

function duration(ms: number | null) {
  if (ms === null) return "—";
  if (ms < 1000) return Math.round(ms) + " ms";
  return ms < 60000 ? (ms / 1000).toFixed(1) + " s" : (ms / 60000).toFixed(1) + " min";
}

function Metrics({ data }: { data: Overview }) {
  const tokens = data.input === null && data.output === null ? null : (data.input ?? 0) + (data.output ?? 0);
  const metrics = [
    { label: "运行次数", icon: Activity, color: "text-blue-600", value: count(data.runs), note: `批处理消息 ${data.messages.toLocaleString()} 条` },
    { label: "成功率", icon: CheckCircle2, color: "text-green-600",
      value: data.runs ? (100 * data.done / data.runs).toFixed(1) + "%" : "—", note: `成功 ${data.done} 次` },
    { label: "Token 用量", icon: Coins, color: "text-indigo-500", value: count(tokens),
      note: data.costUsd !== null ? `已上报 $${data.costUsd.toFixed(4)}` : tokens === null ? "未上报用量" : "仅统计已上报用量" },
    { label: "平均耗时", icon: Clock3, color: "text-amber-600", value: duration(data.avgMs),
      note: data.timedRuns ? `P95 ${duration(data.p95Ms)} · ${data.timedRuns} 次` : "暂无耗时记录" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {metrics.map(({ icon: Icon, label, value, note, color }) => (
        <div className="min-w-0 rounded-xl border p-4" key={label}>
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Icon className={cn("size-4", color)} />{label}
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight">{value}</div>
          <p className="mt-1 text-xs text-muted-foreground">{note}</p>
        </div>
      ))}
    </div>
  );
}

function Breakdown({ data }: { data: Overview }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
      <section className={panel}>
        <h3>运行趋势</h3>
        <Trend points={data.points} />
      </section>
      <section className={panel}>
        <h3>运行结果</h3>
        <Outcomes data={data} />
      </section>
      <section className={panel}>
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="mr-auto">Token 用量</h3>
          <span className="text-xs"><i className="mr-1 inline-block size-2 rounded-sm bg-blue-500" />输入 {count(data.input)}</span>
          <span className="text-xs"><i className="mr-1 inline-block size-2 rounded-sm bg-indigo-300" />输出 {count(data.output)}</span>
        </div>
        <Trend points={data.points} tokens />
      </section>
      <section className={panel}>
        <h3>模型分布</h3>
        <div className="my-4 max-h-36 flex-1 space-y-3 overflow-auto text-xs">
          {!data.models.length && <p className="py-6 text-center text-muted-foreground">暂无模型记录</p>}
          {data.models.map(({ name, runs }) => (
            <div key={name}>
              <div className="mb-1.5 flex gap-2">
                <span className="flex-1 truncate" title={name}>{name}</span>{runs} 次
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-blue-500" style={{ width: 100 * runs / data.runs + "%" }} />
              </div>
            </div>
          ))}
        </div>
        <div className="flex justify-between border-t pt-3 text-xs text-muted-foreground">
          <span>并发峰值 {data.peakActive ?? "—"}</span><span>排队峰值 {data.peakWaiting ?? "—"}</span>
        </div>
      </section>
    </div>
  );
}

type OpenLogs = (entry?: LogEntry) => void;

function Recent({ data, openLogs }: { data: Overview; openLogs: OpenLogs }) {
  return (
    <section className={panel}>
      <div className="flex items-center justify-between">
        <h3>最近异常</h3>
        <Button variant="ghost" size="sm" className="text-primary" onClick={() => openLogs()}>查看日志 <ArrowRight /></Button>
      </div>
      {data.recent.length === 0 && <p className="py-5 text-center text-sm text-muted-foreground">暂无警告或错误</p>}
      {data.recent.map((row, index) => (
        <button key={index} className="flex cursor-pointer items-center gap-3 border-b py-3 text-left text-xs last:border-0 hover:bg-muted/50"
          onClick={() => openLogs(row)}>
          <span className="shrink-0 text-muted-foreground">{row.ts.slice(5, 16).replace("T", " ")}</span>
          <span className={row.level === "warn" ? "text-amber-700" : "text-destructive"}>{row.phase}.{row.event}</span>
          <span className="flex-1 truncate text-muted-foreground">{String(row.err ?? row.terminal ?? row.message ?? "")}</span>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </section>
  );
}

export function OverviewPanel({ profile, openLogs }: { profile: string; openLogs: OpenLogs }) {
  const [period, setPeriod] = useState<Period>("24h");
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function load() {
      try {
        const result = await apiGet<Overview>("/api/stats?" + new URLSearchParams({ profile, period }));
        if (stopped) return;
        setData(result);
        setError("");
      } catch (e) {
        if (!stopped) setError(String((e as Error).message ?? e));
      } finally {
        if (!stopped) timer = window.setTimeout(load, 15000);
      }
    }
    void load();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [profile, period, refresh]);

  return (
    <div className="space-y-4 py-5 text-sm tabular-nums [&_h3]:font-semibold">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold">运行概览</h2>
        <div className="flex rounded-lg bg-zinc-100 p-1">
          {periods.map(([id, label]) => (
            <button key={id} aria-pressed={period === id} className="cursor-pointer rounded-md px-2.5 py-1.5 text-xs text-muted-foreground aria-pressed:bg-white aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs"
              onClick={() => { if (id !== period) { setData(undefined); setPeriod(id); } }}>{label}</button>
          ))}
        </div>
        <Button aria-label="刷新概览" variant="ghost" size="icon" onClick={() => setRefresh((r) => r + 1)}><RefreshCw /></Button>
      </div>
      {error && <p role="alert" className="text-destructive">统计加载失败：{error}</p>}
      {!data && !error && <p className="text-muted-foreground">正在汇总运行记录…</p>}
      {data && <>
        <Metrics data={data} />
        <Breakdown data={data} />
        <Recent data={data} openLogs={openLogs} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          统计数据保存在本地 SQLite 数据库。成功率按全部结束的运行计算，耗时、模型、费用和 Token 仅统计已记录的数据。
        </p>
      </>}
    </div>
  );
}
