"use client";

import { useEffect, useState } from "react";
import { useApp } from "@/components/app/AppContext";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { STUDIO_HEADER } from "@/lib/video/studio/api";
import { Command } from "./Command";

interface View {
  connected: boolean;
  madeAt: string | null;
  usedAt: string | null;
  command?: string;
}

async function ask(method: "GET" | "POST" | "DELETE"): Promise<View> {
  const res = await fetch("/api/workspace/connection", { method, headers: { [STUDIO_HEADER.name]: STUDIO_HEADER.value }, cache: "no-store" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as View;
}

const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Gives the person's own Claude Code everything CreatorBrio keeps, with a key they make and can end here (#630). */
export function ConnectClaude() {
  const { toast } = useApp();
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<"new" | "end" | null>(null);

  useEffect(() => {
    let current = true;
    ask("GET").then(
      (v) => current && setView(v),
      () => undefined
    );
    return () => {
      current = false;
    };
  }, []);

  const change = async (method: "POST" | "DELETE") => {
    setBusy(true);
    try {
      setView(await ask(method));
    } catch {
      toast("That didn't work. Try again.", { tone: "alert" });
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(view!.command!);
      toast("Copied");
    } catch {
      toast("Your browser didn't allow copying. Select the line and copy it.", { tone: "alert" });
    }
  };

  return (
    <div className="space-y-3">
      <p>
        Your own Claude Code can find, open and look at everything CreatorBrio keeps, and save work back into it. What it saves is here when you come back to this window, as a version you can go
        back to. It can&apos;t publish, buy or delete anything.
      </p>
      {view?.command ? (
        <div data-connect-command>
          <p>Run this line once in a terminal. It holds your key, which is shown only now:</p>
          <Command>{view.command}</Command>
          <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={copy}>
            Copy
          </button>
        </div>
      ) : (
        view?.connected && (
          <p className="meta">
            Connected{view.madeAt ? ` since ${when(view.madeAt)}` : ""}. {view.usedAt ? `Last used ${when(view.usedAt)}.` : "Not used yet."}
          </p>
        )
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy || !view} onClick={() => (view?.connected ? setAsking("new") : change("POST"))}>
          {view?.connected ? "Make a new key" : "Connect your Claude"}
        </button>
        {view?.connected && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setAsking("end")}>
            Disconnect
          </button>
        )}
      </div>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking === "end" ? "Disconnect your Claude?" : "Make a new key?"}
        description={asking === "end" ? "Claude Code can't reach your work here any more until you connect it again. Everything it saved stays." : "The key you have stops working, and Claude Code needs the new one."}
        confirmLabel={asking === "end" ? "Disconnect" : "Make a new key"}
        onConfirm={() => void change(asking === "end" ? "DELETE" : "POST")}
      />
    </div>
  );
}
