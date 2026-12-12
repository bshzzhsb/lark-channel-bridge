import { QRCodeSVG } from "qrcode.react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { MeetingPreflight } from "@/lib/types";

/**
 * Permission pre-flight. When the app identity lacks a scope, Feishu's own
 * scope-apply URL comes back in the error — we render it as a button plus a QR
 * (for granting from a phone). The URL is opaque: linked/encoded as-is, never
 * rebuilt.
 */
export function MeetingPreflightPanel({
  pre,
  checking,
  onRecheck,
}: {
  pre: MeetingPreflight | null;
  checking: boolean;
  onRecheck: () => void;
}) {
  if (!pre) {
    return <p className="text-xs text-muted-foreground">{checking ? "检查权限中…" : "—"}</p>;
  }

  if (pre.status === "ok") {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="success">应用权限已就绪</Badge>
        <Button variant="ghost" size="sm" disabled={checking} onClick={onRecheck}>
          重新检查
        </Button>
      </div>
    );
  }

  const isScope = pre.status === "scope-missing";
  return (
    <div className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
      <div className="flex items-center gap-2">
        <Badge variant="destructive">
          {isScope ? "缺少应用权限" : pre.status === "not-in-beta" ? "内测未开通" : "权限状态未知"}
        </Badge>
        <Button variant="ghost" size="sm" disabled={checking} onClick={onRecheck}>
          重新检查
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{pre.message}</p>

      {isScope && (
        <div className="space-y-1">
          <p className="text-xs">
            需要为应用（bot 身份）开通以下权限。探针一次只能报出撞到的那一个，建议一起开完，
            否则入会成功但发言仍会失败：
          </p>
          <ul className="space-y-0.5">
            {pre.requiredScopes.map((r) => {
              const missing = pre.missingScopes.includes(r.scope);
              return (
                <li key={r.scope} className="text-xs">
                  <span className={missing ? "font-mono text-destructive" : "font-mono"}>{r.scope}</span>
                  <span className="text-muted-foreground">
                    {" — "}
                    {r.purpose}
                    {missing ? "（已确认缺失）" : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {pre.consoleUrl && (
        <div className="flex items-start gap-4">
          <div className="space-y-2">
            <Button asChild size="sm">
              <a href={pre.consoleUrl} target="_blank" rel="noreferrer">
                去开通权限
              </a>
            </Button>
            <p className="text-xs text-muted-foreground">开通后点「重新检查」；生效后需重启该 profile。</p>
          </div>
          <div className="rounded-md border bg-white p-2">
            <QRCodeSVG value={pre.consoleUrl} size={96} />
          </div>
        </div>
      )}

      {pre.betaChatUrl && (
        <div className="flex items-start gap-4">
          <div className="space-y-2">
            <Button asChild size="sm">
              <a href={pre.betaChatUrl} target="_blank" rel="noreferrer">
                加入内测群申请开通
              </a>
            </Button>
            <p className="text-xs text-muted-foreground">开通后点「重新检查」。</p>
          </div>
          <div className="rounded-md border bg-white p-2">
            <QRCodeSVG value={pre.betaChatUrl} size={96} />
          </div>
        </div>
      )}

      <div className="space-y-1 border-t pt-2">
        <p className="text-xs">另外需在开发者后台以「长连接」模式订阅事件（无查询接口，只能人工确认）：</p>
        <ul className="space-y-0.5">
          {pre.requiredEvents.map((e) => (
            <li key={e} className="font-mono text-xs text-muted-foreground">
              {e}
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">未订阅也可用：会自动降级为轮询，只是字幕慢几秒。</p>
      </div>
    </div>
  );
}
