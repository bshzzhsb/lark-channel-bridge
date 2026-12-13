import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";
import type { ConfigView as ConfigData } from "@/lib/types";

import { Field, SelectRow } from "./FormFields";

type Discovery = {
  protocol: string;
  warning?: string;
  models: {
    id: string;
    name: string;
    isDefault?: boolean;
    reasoningEfforts?: string[];
    defaultReasoningEffort?: string;
    contextWindow?: number;
  }[];
  options: { id: string; name: string; values: string[] }[];
  imageInput: boolean;
  sessionResume: boolean;
};

export function ModelSettings({
  cfg,
  change,
}: {
  cfg: ConfigData;
  change: (patch: Partial<ConfigData>) => void;
}) {
  const [data, setData] = useState<Discovery>();
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const candidate = cfg.model.trim();

  // 快速切换模型时合并查询，并忽略上一次请求迟到的响应。
  useEffect(() => {
    let active = true;

    setLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({
        profile: cfg.profile,
        model: candidate,
        refresh: refresh ? "1" : "0",
      });
      void apiGet<Discovery>("/api/agent/models?" + params)
        .then((next) => {
          if (!active) return;
          setData(next);
          setProblem(next.warning ?? "");
        })
        .catch((err) => {
          if (!active) return;
          setData(undefined);
          setProblem(String(err.message ?? err));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 350);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cfg.profile, candidate, refresh]);

  const noModels = data?.protocol === "acp" && !data.models.length;
  const selected = data?.models.find((m) => (candidate ? m.id === candidate : m.isDefault));
  const speed = loading ? undefined : data?.options.find((o) => o.id === "speed");

  // 使用表单中的模型作为唯一来源，重新加载和手动选择都会触发同一查询。
  function pick(model: string) {
    change({ model, reasoningEffort: "", agentOptions: {} });
    setRefresh(0);
  }

  return (
    <section className="settings-section">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2>模型设置</h2>
        <span className="text-xs text-muted-foreground">
          {loading ? "正在查询模型…" : data?.protocol}
          {data &&
            !loading &&
            [data.imageInput && "图片输入", data.sessionResume && "会话恢复"]
              .filter(Boolean)
              .map((v) => " · " + v)}
        </span>
        <div className="ml-auto flex gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={loading}
            onClick={() => setRefresh((v) => v + 1)}
          >
            <RefreshCw className={loading ? "animate-spin" : ""} />刷新模型
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => pick("")}>
            恢复默认
          </Button>
        </div>
      </div>
      {problem && <div className="text-xs text-destructive">{problem}</div>}
      <Field
        label="模型 ID / 别名"
        hint={
          noModels
            ? cfg.model
              ? "ACP 未返回模型列表。已保留原设置，可点击恢复默认清除。"
              : "ACP 未返回模型列表，将使用 Agent 默认模型。"
            : "选择模型或输入自定义 ID。留空跟随 CLI 默认值，保存后下一轮生效。"
        }
      >
        <Input
          disabled={noModels}
          value={cfg.model}
          list="agent-models"
          placeholder="跟随 CLI 默认"
          spellCheck={false}
          onChange={(e) => pick(e.target.value)}
        />
        <datalist id="agent-models">
          {data?.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </datalist>
      </Field>
      {selected?.contextWindow && (
        <p className="text-xs text-muted-foreground">上下文窗口 {selected.contextWindow.toLocaleString()} tokens</p>
      )}
      {selected?.reasoningEfforts?.length || cfg.reasoningEffort ? (
        <Field label="推理强度">
          <SelectRow
            value={cfg.reasoningEffort || "default"}
            onChange={(v) => change({ reasoningEffort: v === "default" ? "" : v })}
            options={[
              [
                "default",
                "跟随默认" +
                  (selected?.defaultReasoningEffort ? " · " + selected.defaultReasoningEffort : ""),
              ],
              ...[...new Set([...(selected?.reasoningEfforts ?? []), cfg.reasoningEffort])]
                .filter((v): v is string => !!v && v !== "default")
                .map((v): [string, string] => [v, v]),
            ]}
          />
        </Field>
      ) : null}
      {speed && (
        <Field label={speed.name}>
          <SelectRow
            value={cfg.agentOptions?.speed || "default"}
            onChange={(v) => change({ agentOptions: v === "default" ? {} : { speed: v } })}
            options={[
              ["default", "跟随默认"],
              ...speed.values.filter((v) => v !== "default").map((v): [string, string] => [v, v]),
            ]}
          />
        </Field>
      )}
    </section>
  );
}
