import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet } from "@/lib/api";
import type { KnownChat } from "@/lib/types";

import { MyChatsPane } from "./MyChatsPane";

export function GroupPicker({
  profile,
  open,
  onOpenChange,
  added,
  onPick,
}: {
  profile: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  added: string[];
  onPick: (id: string, name?: string, opts?: { silent?: boolean }) => Promise<boolean>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>选择群</DialogTitle>
          <DialogDescription>
            从 bot 已加入的群里选，或用你的飞书身份从「我的群」里选（可把 bot 拉进去）。
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="bot" className="min-w-0">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="bot">bot 所在的群</TabsTrigger>
            <TabsTrigger value="mine">我的群</TabsTrigger>
          </TabsList>
          <TabsContent value="bot" className="min-w-0">
            <BotChatsPane profile={profile} open={open} added={added} onPick={onPick} />
          </TabsContent>
          <TabsContent value="mine" className="min-w-0">
            <MyChatsPane profile={profile} open={open} added={added} onPick={onPick} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function BotChatsPane({
  profile,
  open,
  added,
  onPick,
}: {
  profile: string;
  open: boolean;
  added: string[];
  onPick: (id: string, name?: string, opts?: { silent?: boolean }) => Promise<boolean>;
}) {
  const [chats, setChats] = useState<KnownChat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setChats(null);
    setError(null);
    setPickingId(null);
    apiGet<{ chats: KnownChat[] }>(`/api/chats?profile=${encodeURIComponent(profile)}`)
      .then((r) => setChats(r.chats))
      .catch((e) => setError(String((e as Error).message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile]);

  const addedSet = new Set(added);
  return (
    <div className="space-y-2 py-2">
      <p className="text-xs text-muted-foreground">只列出 bot 已加入的群（需要该 profile 在线）。</p>
      {error && <p className="text-sm text-destructive">加载失败：{error}</p>}
      {!error && chats === null && <p className="text-sm text-muted-foreground">加载中…</p>}
      {chats && chats.length === 0 && (
        <p className="text-sm text-muted-foreground">
          没有找到群。确认该 profile 在线，且 bot 已被拉进群聊。
        </p>
      )}
      {chats && chats.length > 0 && (
        <div className="max-h-[46vh] divide-y overflow-y-auto rounded-md border">
          {chats.map((c) => (
            <div key={c.id} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">{c.name}</div>
                <div className="truncate font-mono text-xs text-muted-foreground">{c.id}</div>
              </div>
              {addedSet.has(c.id) ? (
                <Badge variant="secondary">已添加</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pickingId === c.id}
                  onClick={async () => {
                    setPickingId(c.id);
                    try {
                      await onPick(c.id, c.name);
                    } finally {
                      setPickingId(null);
                    }
                  }}
                >
                  {pickingId === c.id ? "添加中…" : "添加"}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
