import { type ReactNode, useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { ConfigView as ConfigData } from "@/lib/types";

import { GroupPicker } from "./GroupPicker";

export function AccessSettings({
  cfg,
  savedMode,
  runtimeId,
  onChange,
}: {
  cfg: ConfigData;
  savedMode: ConfigData["mode"];
  runtimeId?: string;
  onChange: (next: ConfigData["access"]) => void;
}) {
  const { profile } = cfg;
  const savedTeam = savedMode === "team";
  const draftTeam = cfg.mode === "team";

  // chat_id → display name, for the allowed-chats list. Seeded from the bot's
  // known chats and topped up with names captured when adding from the picker.
  const [chatNames, setChatNames] = useState<Record<string, string>>({});
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let cancelled = false;
    const target = encodeURIComponent(profile);

    void apiGet<{ chats: { id: string; name: string }[] }>(`/api/chats?profile=${target}`)
      .then(({ chats }) => {
        if (!cancelled) setChatNames(Object.fromEntries(chats.map(({ id, name }) => [id, name])));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [profile, runtimeId]);

  function setBusy(key: string, active: boolean) {
    setBusyKeys((prev) => {
      const next = new Set(prev);
      if (active) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  // 白名单和群级 @ 规则即时生效，响应只更新 access，保留其他未提交的设置。
  async function updateAccess(
    key: string,
    body:
      | { action: "add" | "remove"; kind: "user" | "admin" | "chat"; id: string }
      | { action: "set-mention"; kind: "chat"; id: string; requireMention: boolean | null },
    successMessage: string,
    opts?: { silent?: boolean },
  ): Promise<boolean> {
    if (busyKeys.has(key)) return false;
    setBusy(key, true);
    try {
      const next = await apiPost<ConfigData["access"]>(
        `/api/access?profile=${encodeURIComponent(profile)}`,
        body,
      );
      onChange(next);
      if (!opts?.silent) toast.success(successMessage);
      return true;
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
      return false;
    } finally {
      setBusy(key, false);
    }
  }

  function access(
    action: "add" | "remove",
    kind: "user" | "admin" | "chat",
    id: string,
    opts?: { silent?: boolean },
  ): Promise<boolean> {
    const trimmed = id.trim();
    if (!trimmed) return Promise.resolve(false);
    const key = action === "add" ? `add:${kind}` : `remove:${kind}:${trimmed}`;
    return updateAccess(
      key,
      { action, kind, id: trimmed },
      action === "add" ? "已添加" : "已移除",
      opts,
    );
  }

  function setMention(id: string, requireMention: boolean | null) {
    return updateAccess(
      `mention:${id}`,
      { action: "set-mention", kind: "chat", id, requireMention },
      "已更新群聊 @ 规则",
    );
  }

  return (
    <section className="settings-section">
      <div>
        <div className="flex items-center gap-2">
          <h2>访问控制</h2>
          <Badge variant="success">即时生效</Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">在此处添加、移除或修改规则会立即保存，无需点击底部保存按钮。</p>
      </div>
      <div className="space-y-6">
        {savedTeam ? (
          <p className="text-xs text-primary">
            当前为团队版，访问控制不生效（任何人可用）；以下配置保留，切回个人版后恢复。
          </p>
        ) : draftTeam && (
          <p className="text-xs text-amber-700">
            你在「常规设置」中切换为了团队版（尚未保存），保存后访问控制将暂停生效。
          </p>
        )}
        <AccessList
          kind="user"
          label="允许私聊的用户"
          placeholder="输入用户 open_id，如 ou_..."
          ids={cfg.access.allowedUsers}
          busyKeys={busyKeys}
          onAdd={(id) => access("add", "user", id)}
          onRemove={(id) => access("remove", "user", id)}
        />
        <Separator />
        <AllowedChats
          profile={profile}
          ids={cfg.access.allowedChats}
          chatRequireMention={cfg.access.chatRequireMention}
          chatNames={chatNames}
          globalRequire={cfg.requireMentionInGroup}
          busyKeys={busyKeys}
          onAdd={async (id, name, opts) => {
            const ok = await access("add", "chat", id, opts);
            if (ok && name) setChatNames((m) => ({ ...m, [id]: name }));
            return ok;
          }}
          onRemove={(id) => access("remove", "chat", id)}
          onSetMention={setMention}
        />
        <Separator />
        <AccessList
          kind="admin"
          label="管理员"
          placeholder="输入用户 open_id，如 ou_..."
          ids={cfg.access.admins}
          busyKeys={busyKeys}
          onAdd={(id) => access("add", "admin", id)}
          onRemove={(id) => access("remove", "admin", id)}
        />
      </div>
    </section>
  );
}

function AddIdRow({
  ariaLabel,
  placeholder,
  adding,
  leading,
  inputClassName,
  onAdd,
}: {
  ariaLabel: string;
  placeholder: string;
  adding: boolean;
  leading?: ReactNode;
  inputClassName?: string;
  onAdd: (id: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");

  async function submit() {
    if (adding || !draft.trim()) return;
    if (await onAdd(draft)) setDraft("");
  }

  return (
    <div className="flex flex-wrap gap-2">
      {leading}
      <Input
        className={inputClassName}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={draft}
        disabled={adding}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
      />
      <Button variant="outline" disabled={adding || !draft.trim()} onClick={() => void submit()}>
        {adding ? "添加中…" : "添加"}
      </Button>
    </div>
  );
}

function AllowedChats({
  profile,
  ids,
  chatRequireMention,
  chatNames,
  globalRequire,
  busyKeys,
  onAdd,
  onRemove,
  onSetMention,
}: {
  profile: string;
  ids: string[];
  chatRequireMention: Record<string, boolean>;
  chatNames: Record<string, string>;
  globalRequire: boolean;
  busyKeys: Set<string>;
  onAdd: (id: string, name?: string, opts?: { silent?: boolean }) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
  onSetMention: (id: string, requireMention: boolean | null) => Promise<boolean>;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);

  return (
    <div className="space-y-2">
      <Label>允许响应的群（{ids.length}）</Label>
      <div className="divide-y rounded-md border">
        {ids.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">（暂无）</p>}
        {ids.map((id) => {
          const override = chatRequireMention[id];
          const value = override === undefined ? "global" : override ? "on" : "off";
          const removing = busyKeys.has(`remove:chat:${id}`);
          const updatingMention = busyKeys.has(`mention:${id}`);
          return (
            <div key={id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 basis-full sm:flex-1">
                {chatNames[id] && <div className="truncate text-sm">{chatNames[id]}</div>}
                <div className="truncate font-mono text-xs text-muted-foreground">{id}</div>
              </div>
              <Select
                value={value}
                disabled={updatingMention || removing}
                onValueChange={(v) => void onSetMention(id, v === "global" ? null : v === "on")}
              >
                <SelectTrigger aria-label="群聊 @ 规则" className="h-8 w-[176px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">跟随全局（{globalRequire ? "需 @" : "无需 @"}）</SelectItem>
                  <SelectItem value="on">需要 @</SelectItem>
                  <SelectItem value="off">无需 @</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="ghost" size="sm" disabled={removing} onClick={() => void onRemove(id)}>
                {removing ? "移除中…" : "移除"}
              </Button>
            </div>
          );
        })}
      </div>
      <AddIdRow
        ariaLabel="群 ID"
        placeholder="或手动输入 oc_..."
        adding={busyKeys.has("add:chat")}
        inputClassName="min-w-32 flex-1"
        leading={<Button variant="outline" onClick={() => setPickerOpen(true)}>选择群</Button>}
        onAdd={(id) => onAdd(id)}
      />
      <p className="text-xs text-muted-foreground">
        每个群可单独设置是否需要 @ 机器人。「跟随全局」使用「常规设置」中的默认值。
      </p>
      <GroupPicker
        profile={profile}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        added={ids}
        onPick={onAdd}
      />
    </div>
  );
}

function AccessList({
  kind,
  label,
  placeholder,
  ids,
  busyKeys,
  onAdd,
  onRemove,
}: {
  kind: "user" | "admin";
  label: string;
  placeholder: string;
  ids: string[];
  busyKeys: Set<string>;
  onAdd: (id: string) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
}) {
  return (
    <div className="space-y-2">
      <Label>
        {label}（{ids.length}）
      </Label>
      <div className="divide-y rounded-md border">
        {ids.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">（暂无）</p>}
        {ids.map((id) => {
          const removing = busyKeys.has(`remove:${kind}:${id}`);
          return (
            <div key={id} className="flex items-center gap-2 px-3 py-2">
              <span className="flex-1 truncate font-mono text-xs">{id}</span>
              <Button variant="ghost" size="sm" disabled={removing} onClick={() => void onRemove(id)}>
                {removing ? "移除中…" : "移除"}
              </Button>
            </div>
          );
        })}
      </div>
      <AddIdRow
        ariaLabel={label}
        placeholder={placeholder}
        adding={busyKeys.has(`add:${kind}`)}
        inputClassName="flex-1"
        onAdd={onAdd}
      />
    </div>
  );
}
