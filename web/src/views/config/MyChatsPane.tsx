import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { LIST_SCOPES, type MyChatsProps, useMyChats } from "./useMyChats";

export function MyChatsPane({ profile, open, added, onPick }: MyChatsProps) {
  const { auth, list, error, busy, pullingId } = useMyChats({ profile, open, onPick });
  const { status, login, pendingPull, canList, startAuth, completeAuth, cancelAuth } = auth;

  // Device flow in progress (either the initial view-groups grant, or the
  // on-demand add-member grant) → show the QR / completion UI.
  if (login) {
    return (
      <div className="space-y-3 py-2">
        <p className="text-sm text-muted-foreground">
          {pendingPull
            ? "把 bot 拉进群需要授权「添加群成员」权限。"
            : "列出「我的群」需要授权「查看群」权限。"}
        </p>
        <div className="flex flex-col items-center gap-2">
          <div className="rounded-lg border bg-white p-3">
            <QRCodeSVG value={login.verificationUrl} size={160} />
          </div>
          <a
            href={login.verificationUrl}
            target="_blank"
            rel="noreferrer"
            className="break-all text-sm text-primary underline"
          >
            在浏览器打开授权
          </a>
          {login.userCode && (
            <p className="text-xs text-muted-foreground">
              验证码：<span className="font-mono">{login.userCode}</span>
            </p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">在浏览器里同意授权后，点下面按钮完成。</p>
        <div className="flex gap-2">
          <Button className="flex-1" onClick={completeAuth} disabled={busy}>
            {busy ? "确认中…" : "我已完成授权"}
          </Button>
          <Button variant="outline" onClick={cancelAuth} disabled={busy}>
            取消
          </Button>
        </div>
      </div>
    );
  }

  // Authorized for listing? If not, prompt the view-only grant.
  if (status && !canList) {
    return (
      <div className="space-y-3 py-2">
        <p className="text-sm text-muted-foreground">
          列出「我的群」需要用你的飞书身份授权一次（只需「查看群」权限）。
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button onClick={() => startAuth(LIST_SCOPES)} disabled={busy}>
          {busy ? "请稍候…" : "去授权（查看群）"}
        </Button>
      </div>
    );
  }

  return (
    <ChatSearch
      list={list}
      pullingId={pullingId}
      error={error}
      userName={status?.userName}
      added={added}
      onPick={onPick}
    />
  );
}

function ChatSearch({
  list,
  pullingId,
  error,
  userName,
  added,
  onPick,
}: Pick<MyChatsProps, "added" | "onPick"> &
  Pick<ReturnType<typeof useMyChats>, "list" | "pullingId" | "error"> & { userName?: string }) {
  const { chats, nextToken, query, setQuery, listing, fetchChats, pullBot } = list;
  const [pickingId, setPickingId] = useState<string | null>(null);
  const addedSet = new Set(added);

  return (
    <div className="space-y-2 py-2">
      {userName && <p className="text-xs text-muted-foreground">已授权：{userName}</p>}
      <div className="flex gap-2">
        <Input
          placeholder="按群名搜索…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void fetchChats(true);
          }}
        />
        <Button variant="outline" disabled={listing} onClick={() => void fetchChats(true)}>
          搜索
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!error && chats === null && listing && <p className="text-sm text-muted-foreground">加载中…</p>}
      {chats && chats.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {query.trim() ? "没搜到匹配的群。" : "没找到你所在的群。"}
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
              {!c.botInIt && (
                <Button size="sm" variant="ghost" disabled={pullingId !== null} onClick={() => void pullBot(c.id)}>
                  {pullingId === c.id ? "拉入中…" : "拉bot进群"}
                </Button>
              )}
              {addedSet.has(c.id) ? (
                <Badge variant="secondary">已添加</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pickingId === c.id || pullingId === c.id}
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
      {nextToken && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full"
          disabled={listing}
          onClick={() => void fetchChats(false)}
        >
          {listing ? "加载中…" : "加载更多"}
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        bot 不在的群，先「拉bot进群」它才能在群里响应；「添加」只是把群加入允许列表。
      </p>
    </div>
  );
}
