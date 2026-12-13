import { useId, useState } from "react";

import { cn } from "@/lib/utils";

import type { Overview, TrendPoint } from "../../../../src/ui/monitor/types";

export function count(n: number | null) {
  if (n == null) return "—";
  return n >= 1000 ? n.toLocaleString("en", { notation: "compact", maximumFractionDigits: 1 }) : String(n);
}

function axisMax(value: number) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, value / 4)));
  return Math.ceil(value / 4 / magnitude) * magnitude * 4;
}

export function Trend({ points, tokens = false }: { points: TrendPoint[]; tokens?: boolean }) {
  const [hovered, setHovered] = useState<number>();
  const gradient = useId();
  const values = points.map((p) => tokens ? (p.input ?? 0) + (p.output ?? 0) : p.runs);
  const max = axisMax(Math.max(1, ...values));
  const step = 100 / points.length;
  const center = (i: number) => (i + 0.5) * step;
  const y = (v: number) => 100 - v / max * 100;
  const line = values.map((v, i) => `${i ? "L" : "M"} ${center(i)} ${y(v)}`).join(" ");
  const current = hovered === undefined ? undefined : points[hovered];
  const missing = tokens && points.every((p) => p.input === null && p.output === null);

  if (missing) return <div className="grid h-40 place-items-center text-sm text-muted-foreground">该时段未上报 Token 用量</div>;

  return (
    <div className="mt-6 mb-7 ml-9 mr-4">
      <div className="relative h-32 whitespace-nowrap text-[11px] text-muted-foreground" onMouseLeave={() => setHovered(undefined)}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="absolute w-full border-t border-dashed" style={{ top: i * 25 + "%" }}>
            <span className="absolute right-full mr-2 -translate-y-1/2">{count(max * (4 - i) / 4)}</span>
          </div>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute size-full overflow-visible" aria-hidden>
          {tokens ? points.map((point, i) => (
            <g key={i}>
              <rect x={center(i) - step * .32} y={y(point.input ?? 0)} width={step * .64}
                height={(point.input ?? 0) / max * 100} fill="#3b82f6" />
              <rect x={center(i) - step * .32} y={y(values[i])} width={step * .64}
                height={(point.output ?? 0) / max * 100} fill="#a5b4fc" />
            </g>
          )) : (
            <>
              <defs>
                <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                  <stop stopColor="#3b82f6" stopOpacity=".22" />
                  <stop offset="1" stopColor="#3b82f6" stopOpacity=".015" />
                </linearGradient>
              </defs>
              <path d={`${line} V100 H${center(0)} Z`} fill={`url(#${gradient})`} />
              <path d={line} stroke="#2563eb" fill="none" vectorEffect="non-scaling-stroke" strokeWidth="2.25" strokeLinejoin="round" />
            </>
          )}
        </svg>
        {points.map((point, i) => {
          const label = tokens ? `输入 ${point.input ?? "—"} · 输出 ${point.output ?? "—"}` : `${point.runs} 次运行`;
          return (
            <button key={i} aria-label={`${point.label} ${label}`} tabIndex={i === 0 ? 0 : -1}
              onKeyDown={(e) => {
                const node = e.key === "ArrowLeft" ? e.currentTarget.previousElementSibling
                  : e.key === "ArrowRight" ? e.currentTarget.nextElementSibling : null;
                if (node instanceof HTMLButtonElement) node.focus();
              }}
              className={cn("absolute h-full cursor-crosshair", hovered === i && "bg-blue-500/10")}
              style={{ left: i * step + "%", width: step + "%" }}
              onMouseEnter={() => setHovered(i)} onFocus={() => setHovered(i)} onBlur={() => setHovered(undefined)}
              onClick={() => setHovered(i)}>
              {i % Math.ceil(points.length / 5) === 0 && (
                <span className="absolute top-full left-1/2 mt-2 -translate-x-1/2">{point.label}</span>
              )}
            </button>
          );
        })}
        {current && hovered !== undefined && (
          <div className="pointer-events-none absolute -top-4 z-10 w-max rounded-lg bg-zinc-900 px-3 py-2 text-xs leading-5 text-white shadow"
            style={{ left: `clamp(0px, calc(${center(hovered)}% - 55px), calc(100% - 115px))` }}>
            <div className="text-zinc-300">{current.label}</div>
            {tokens ? <>输入 {current.input?.toLocaleString() ?? "—"}<br />输出 {current.output?.toLocaleString() ?? "—"}</> : `${current.runs} 次运行`}
          </div>
        )}
      </div>
    </div>
  );
}

export function Outcomes({ data }: { data: Overview }) {
  const parts = [
    { name: "成功", color: "#16a34a", value: data.done },
    { name: "失败", color: "#ef4444", value: data.error },
    { name: "超时", color: "#f59e0b", value: data.idle_timeout },
    { name: "已中断", color: "#a1a1aa", value: data.interrupted },
  ];
  let offset = 0;
  const stops = parts.map(({ color, value }) => {
    const from = offset;
    offset += value / (data.runs || 1) * 100;
    return `${color} ${from}% ${offset}%`;
  });
  return (
    <div className="flex flex-1 flex-wrap items-center justify-center gap-6 py-4">
      <div className="size-28 rounded-full bg-muted p-3"
        style={{ background: data.runs ? `conic-gradient(${stops.join(",")})` : undefined }}>
        <div className="grid size-full place-content-center rounded-full bg-white text-center">
          <b className="text-xl font-semibold">{count(data.runs)}</b>
          <span className="text-xs text-muted-foreground">总运行</span>
        </div>
      </div>
      <ul className="min-w-24 flex-1 space-y-3 text-xs">
        {parts.map((p) => (
          <li key={p.name} className="flex items-center gap-2">
            <span className="size-2 rounded-full" style={{ background: p.color }} />{p.name}
            <span className="ml-auto font-medium">{p.value.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
