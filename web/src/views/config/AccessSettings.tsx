import { useEffect, useState } from "react";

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
  runtimeId,
  onChange,
}: {
  cfg: ConfigData;
  runtimeId?: string;
  onChange: (next: ConfigData["access"]) => void;
}) {
  const { profile } = cfg;
  const team = cfg.mode === "team";

  // chat_id → display name, for the allowed-chats list. Seeded from the bot's
  // known chats and topped up with names captured when adding from the picker.
  const [chatNames, setChatNames] = useState<Record<string, string>>({});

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

  // 白名单和群级 @ 规则即时生效，响应只更新 access，保留其他未提交的设置。
  async function updateAccess(
    body:
      | { action: "add" | "remove"; kind: "user" | "admin" | "chat"; id: string }
      | { action: "set-mention"; kind: "chat"; id: string; requireMention: boolean | null },
  ) {
    try {
      const next = await apiPost<ConfigData["access"]>(
        `/api/access?profile=${encodeURIComponent(profile)}`,
        body,
      );
      onChange(next);
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    }
  }

  function access(action: "add" | "remove", kind: "user" | "admin" | "chat", id: string) {
    if (id.trim()) return updateAccess({ action, kind, id: id.trim() });
  }

  function setMention(id: string, requireMention: boolean | null) {
    return updateAccess({ action: "set-mention", kind: "chat", id, requireMention });
  }

  return (
    <section className="settings-section">
      <div>
        <h2>访问控制</h2>
        <p className="mt-1 text-xs text-muted-foreground">在此处添加、移除和修改规则会直接保存。</p>
      </div>
      <div className="space-y-6">
        {team && (
          <p className="text-xs text-primary">
            团队版下访问控制不生效（任何人可用）；以下配置保留，切回个人版后恢复。
          </p>
        )}
        <AccessList
          label="允许私聊的用户"
          placeholder="输入用户 open_id，如 ou_..."
          ids={cfg.access.allowedUsers}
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
          onAdd={(id, name) => {
            void access("add", "chat", id);
            if (name) setChatNames((m) => ({ ...m, [id]: name }));
          }}
          onRemove={(id) => access("remove", "chat", id)}
          onSetMention={setMention}
        />
        <Separator />
        <AccessList
          label="管理员"
          placeholder="输入用户 open_id，如 ou_..."
          ids={cfg.access.admins}
          onAdd={(id) => access("add", "admin", id)}
          onRemove={(id) => access("remove", "admin", id)}
        />
      </div>
    </section>
  );
}

function AllowedChats({
  profile,
  ids,
  chatRequireMention,
  chatNames,
  globalRequire,
  onAdd,
  onRemove,
  onSetMention,
}: {
  profile: string;
  ids: string[];
  chatRequireMention: Record<string, boolean>;
  chatNames: Record<string, string>;
  globalRequire: boolean;
  onAdd: (id: string, name?: string) => void;
  onRemove: (id: string) => void;
  onSetMention: (id: string, requireMention: boolean | null) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState("");

  return (
    <div className="space-y-2">
      <Label>允许响应的群（{ids.length}）</Label>
      <div className="divide-y rounded-md border">
        {ids.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">（暂无）</p>}
        {ids.map((id) => {
          const override = chatRequireMention[id];
          const value = override === undefined ? "global" : override ? "on" : "off";
          return (
            <div key={id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 basis-full sm:flex-1">
                {chatNames[id] && <div className="truncate text-sm">{chatNames[id]}</div>}
                <div className="truncate font-mono text-xs text-muted-foreground">{id}</div>
              </div>
              <Select
                value={value}
                onValueChange={(v) => onSetMention(id, v === "global" ? null : v === "on")}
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
              <Button variant="ghost" size="sm" onClick={() => onRemove(id)}>
                移除
              </Button>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setPickerOpen(true)}>
          选择群
        </Button>
        <Input className="min-w-32 flex-1" aria-label="群 ID" placeholder="或手动输入 oc_..." value={draft} onChange={(e) => setDraft(e.target.value)} />
        <Button
          variant="outline"
          onClick={() => {
            onAdd(draft);
            setDraft("");
          }}
        >
          添加
        </Button>
      </div>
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
  label,
  placeholder,
  ids,
  onAdd,
  onRemove,
}: {
  label: string;
  placeholder: string;
  ids: string[];
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <div className="space-y-2">
      <Label>
        {label}（{ids.length}）
      </Label>
      <div className="rounded-md border divide-y">
        {ids.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">（暂无）</p>}
        {ids.map((id) => (
          <div key={id} className="flex items-center gap-2 px-3 py-2">
            <span className="flex-1 truncate font-mono text-xs">{id}</span>
            <Button variant="ghost" size="sm" onClick={() => onRemove(id)}>
              移除
            </Button>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Input aria-label={label} placeholder={placeholder} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <Button
          variant="outline"
          onClick={() => {
            onAdd(draft);
            setDraft("");
          }}
        >
          添加
        </Button>
      </div>
    </div>
  );
}
