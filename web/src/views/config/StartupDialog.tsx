import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { AgentKind } from "@/lib/types";

import { localAgents } from "../../../../src/config/agent-kinds";
import type { StartupView as Startup } from "../../../../src/ui/api/types";
import { agents } from "../profiles/navigation";
import { Field, SelectRow, ToggleRow } from "./FormFields";

const jsonFields = [
  ["reference", "应用密钥引用", '{"source":"env","id":"APP_SECRET"}'],
  ["secrets", "当前 Profile 的密钥配置", '{"providers":{"local":{"source":"env","allowlist":["APP_SECRET"]}},"defaults":{"env":"local"}}'],
  ["globalSecrets", "全局密钥配置（影响所有继承者）", '{"providers":{},"defaults":{}}'],
] as const;

function jsonText(value: unknown) {
  return value ? JSON.stringify(value, null, 2) : "";
}

function formatDraft(data: Startup) {
  return { ...data, appSecret: "", reference: jsonText(data.reference),
    secrets: jsonText(data.secrets), globalSecrets: jsonText(data.globalSecrets) };
}

type Draft = ReturnType<typeof formatDraft>;

function payload(draft: Draft) {
  const body: Startup = { ...draft };
  for (const [key, label] of jsonFields) {
    try {
      body[key] = draft[key].trim() ? JSON.parse(draft[key]) : null;
    } catch {
      throw Error(label + "的 JSON 格式不正确");
    }
  }
  return body;
}

export function StartupDialog({ profile, disabled, reload }: {
  profile: string; disabled: boolean; reload: () => void;
}) {
  const [initial, setInitial] = useState<Draft>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = "/api/profiles/startup?profile=" + encodeURIComponent(profile);

  async function open() {
    setBusy(true);
    setError("");
    try {
      const next = formatDraft(await apiGet<Startup>(path));
      setInitial(next);
      setDraft(next);
    } catch (e) {
      toast.error(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setDraft(undefined);
    setInitial(undefined);
  }

  async function save() {
    if (!draft || !initial || busy) return;
    setBusy(true);
    setError("");
    try {
      if (draft.appSecret && draft.reference !== initial.reference)
        throw Error("请只填写新 App Secret 或修改密钥引用中的一项");
      await apiPost(path, payload(draft));
      close();
      toast.success("启动设置已保存，下次启动生效");
      reload();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  const update = (patch: Partial<Draft>) => setDraft((prev) => prev && { ...prev, ...patch });
  const kind = draft?.agentKind;
  const changed = JSON.stringify(initial) !== JSON.stringify(draft);
  return (
    <>
      <Button variant="outline" disabled={disabled || busy} onClick={open}>编辑启动设置</Button>
      {draft && kind && <Dialog open onOpenChange={(value) => {
        if (!value && !busy && (!changed || window.confirm("放弃启动设置的修改？"))) close();
      }}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>启动设置 · {profile}</DialogTitle>
          <DialogDescription>仅使用可信的本机程序和密钥提供方。更换应用前请核对现有访问规则。</DialogDescription>
          <Field label="Agent 类型" hint={initial?.agentKind !== kind ? "保存后将清除原有模型、推理档位和速度选项。" : undefined}>
            <SelectRow value={kind} options={agents.map((a) => [a.kind, a.label])}
              onChange={(v) => update({ agentKind: v as AgentKind })} />
          </Field>
          {kind !== "claude" && <Field label="可执行文件" hint="填写绝对路径或命令名，留空自动查找。">
            <Input value={draft.binaries[kind] ?? ""} placeholder={localAgents[kind].binary}
              onChange={(e) => update({ binaries: { ...draft.binaries, [kind]: e.target.value } })} />
          </Field>}
          {kind === "codex" && <>
            <Field label="CODEX_HOME" hint="留空时按下方策略选择目录。">
              <Input value={draft.codexHome} onChange={(e) => update({ codexHome: e.target.value })} />
            </Field>
            {!draft.codexHome && <ToggleRow label="继承用户的 Codex 目录" hint="关闭后使用 Profile 独立目录。"
              checked={draft.inheritCodexHome} onChange={(inheritCodexHome) => update({ inheritCodexHome })} />}
            <ToggleRow label="忽略用户配置" hint="如目录中已有 config.toml 且无法忽略，启动会失败。"
              checked={draft.ignoreUserConfig} onChange={(ignoreUserConfig) => update({ ignoreUserConfig })} />
            <ToggleRow label="忽略用户规则" hint="已有 .rules 无法忽略时会阻止启动。"
              checked={draft.ignoreRules} onChange={(ignoreRules) => update({ ignoreRules })} />
          </>}
          <h3 className="border-t pt-4 text-sm font-semibold">应用凭据</h3>
          <Field label="平台">
            <SelectRow value={draft.tenant} options={[["feishu", "飞书"], ["lark", "Lark"]]}
              onChange={(tenant) => update({ tenant })} />
          </Field>
          <Field label="App ID">
            <Input value={draft.appId} onChange={(e) => update({ appId: e.target.value })} />
          </Field>
          <Field label="新 App Secret" hint="留空保留原密钥。新密钥经验证后加密保存并替换原引用。">
            <Input type="password" autoComplete="new-password" value={draft.appSecret}
              onChange={(e) => update({ appSecret: e.target.value })} />
          </Field>
          <details className="space-y-3 border-t pt-4">
            <summary className="cursor-pointer text-sm font-medium">密钥引用与提供方（JSON）</summary>
            <p className="text-xs leading-relaxed text-muted-foreground">
              支持 env、file、exec。保留 •••••• 可沿用隐藏值。Profile 配置留空时继承全局配置。
              全局修改会影响其他 Profile。这里的内容以明文保存，请勿填写密钥值。
            </p>
            {jsonFields.map(([key, label, example]) => <label key={key} className="block text-sm">
              {label}
              <textarea className="mt-2 block w-full rounded-md border p-2 font-mono text-xs" rows={key === "reference" ? 4 : 7}
                placeholder={example} spellCheck={false} value={draft[key]}
                onChange={(e) => update({ [key]: e.target.value })} />
            </label>)}
          </details>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
            <Button disabled={disabled || busy || !changed} onClick={save}>{busy ? "保存中…" : "保存启动设置"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </>
  );
}
