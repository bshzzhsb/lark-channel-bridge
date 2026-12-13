import { useEffect, useState } from "react";

import { toast } from "@/components/ui/sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { DeviceLogin, UserAuthStatus, UserChat } from "@/lib/types";

// Minimal scopes, matching the backend. Listing needs only view; adding a
// member additionally needs the write scope (requested on demand).
export const LIST_SCOPES = ["im:chat:read"];
const ADD_BOT_SCOPES = ["im:chat:read", "im:chat.members:write_only"];

export type MyChatsProps = {
  profile: string;
  open: boolean;
  added: string[];
  onPick: (id: string, name?: string, opts?: { silent?: boolean }) => Promise<boolean>;
};

// 授权、搜索和分页共用同一份群列表。补充授权后只重试此前选中的群。
export function useMyChats({ profile, open, onPick }: Omit<MyChatsProps, "added">) {
  const [status, setStatus] = useState<UserAuthStatus | null>(null);
  const [chats, setChats] = useState<UserChat[] | null>(null);
  const [nextToken, setNextToken] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState<DeviceLogin | null>(null);
  const [busy, setBusy] = useState(false);
  const [pullingId, setPullingId] = useState<string | null>(null);
  // A chat we couldn't add yet because the add-member scope was missing; retried
  // after the user grants it. Also drives the authorize-prompt wording.
  const [pendingPull, setPendingPull] = useState<string | null>(null);

  const canList = Boolean(status?.loggedIn && status?.scopes.includes("im:chat:read"));

  const loadStatus = () =>
    apiGet<UserAuthStatus>(`/api/auth/status?profile=${encodeURIComponent(profile)}`)
      .then((s) => {
        setStatus(s);
        return s;
      })
      .catch((e) => {
        setError(String((e as Error).message ?? e));
        return null;
      });

  // Fetch a page of chats (8 at a time). reset=true starts over with the current
  // search query; otherwise it appends the next page via the pagination token.
  async function fetchChats(reset: boolean) {
    setListing(true);
    setError(null);
    if (reset) setChats(null);
    try {
      const params = new URLSearchParams({ profile });
      if (query.trim()) params.set("query", query.trim());
      if (!reset && nextToken) params.set("pageToken", nextToken);
      const r = await apiGet<{ chats: UserChat[]; nextPageToken?: string }>(
        `/api/user-chats?${params.toString()}`,
      );
      setChats((prev) => (reset || !prev ? r.chats : [...prev, ...r.chats]));
      setNextToken(r.nextPageToken);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setListing(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    setChats(null);
    setNextToken(undefined);
    setQuery("");
    setLogin(null);
    setError(null);
    setStatus(null);
    setPendingPull(null);
    void loadStatus().then((s) => {
      if (s?.loggedIn && s.scopes.includes("im:chat:read")) void fetchChats(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile]);

  async function startAuth(scopes: string[]) {
    setBusy(true);
    setError(null);
    try {
      setLogin(await apiPost<DeviceLogin>("/api/auth/login/start", { profile, scopes }));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function completeAuth() {
    if (!login) return;
    setBusy(true);
    try {
      await apiPost("/api/auth/login/complete", { profile, deviceCode: login.deviceCode });
      setLogin(null);
      toast.success("授权成功");
      const s = await loadStatus();
      const pull = pendingPull;
      setPendingPull(null);
      if (pull) {
        await pullBot(pull);
      } else if (s?.loggedIn && s.scopes.includes("im:chat:read")) {
        await fetchChats(true);
      }
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function pullBot(id: string) {
    setBusy(true);
    setPullingId(id);
    try {
      const r = await apiPost<{ ok: boolean; pending?: boolean; needAuth?: boolean; message?: string }>(
        "/api/chats/add-bot",
        { profile, chatId: id },
      );
      if (r.needAuth) {
        // Missing the add-member scope → grant it, then retry this pull.
        setPendingPull(id);
        toast.message("拉bot进群需要额外授权（添加群成员）");
        await startAuth(ADD_BOT_SCOPES);
        return;
      }
      if (!r.ok) {
        toast.error(r.message ?? "把 bot 拉进群失败");
        return;
      }
      if (r.pending) {
        toast.success("已申请，等待群主/管理员通过");
      } else {
        const addedOk = await onPick(id, chats?.find((c) => c.id === id)?.name, { silent: true });
        if (addedOk) toast.success("已把 bot 拉进群，并加入允许列表");
      }
      // Mark it in-place so the row updates without losing the current page.
      setChats((prev) => prev?.map((c) => (c.id === id ? { ...c, botInIt: true } : c)) ?? prev);
    } catch (e) {
      toast.error(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
      setPullingId(null);
    }
  }

  function cancelAuth() {
    setLogin(null);
    setPendingPull(null);
  }

  return {
    auth: { status, login, pendingPull, canList, startAuth, completeAuth, cancelAuth },
    list: { chats, nextToken, query, setQuery, listing, fetchChats, pullBot },
    error,
    busy,
    pullingId,
  };
}
