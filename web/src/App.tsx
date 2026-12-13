import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { apiGet } from "@/lib/api";
import type { OnboardState } from "@/lib/types";
import { OnboardWizard } from "@/views/OnboardWizard";
import { Console } from "@/views/profiles/Console";
import { Brand } from "@/views/profiles/Sidebar";

export function App() {
  const [onboard, setOnboard] = useState<OnboardState>();
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setOnboard(await apiGet<OnboardState>("/api/onboard/state"));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <>
      {onboard?.hasConfig ? <Console initialProfile={onboard.activeProfile} /> : (
        <main className="grid min-h-dvh place-content-center justify-items-center gap-6 bg-sidebar p-4">
          <Brand />
          {error ? (
            <div role="alert" className="space-y-3 text-center text-sm text-destructive">
              <p>加载失败：{error}</p>
              <Button variant="outline" onClick={load}>重试</Button>
            </div>
          ) : onboard ? (
            <section className="w-full max-w-md rounded-xl border bg-background p-6 shadow-sm sm:p-8">
              <h1 className="mb-5 text-center text-xl font-semibold">初始化 AI 助手</h1>
              <OnboardWizard onCreated={(name) => setOnboard({ ...onboard, hasConfig: true, activeProfile: name })} />
            </section>
          ) : <p className="text-sm text-muted-foreground">加载中…</p>}
        </main>
      )}
      <Toaster />
    </>
  );
}
