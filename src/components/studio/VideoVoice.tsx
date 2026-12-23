"use client";

import { useApp } from "@/components/app/AppContext";
import { useAppStatus } from "@/components/app/useAppStatus";
import { Button } from "@/components/ui/button";
import { brandDisplayName } from "@/lib/brand-display";
import { videoVoice } from "@/lib/video/studio/video-voice";
import { useWorkspace } from "./workspace";

/**
 * Which voice this video is narrated in, and a way to move it to the brand's
 * when that has changed since (#512). A video keeps the voice it was made
 * with, so this is how a voice or model the provider refused is replaced. It
 * is one ordinary edit: undo brings the earlier voice back, and with it the
 * takes already paid for.
 */
export function VideoVoice({ busy, working, narrated }: { busy: boolean; working: boolean; narrated: boolean }) {
  const { state, session } = useWorkspace();
  const { brands } = useApp();
  const status = useAppStatus();
  const production = state.view.production;
  const brand = brands.find((b) => b.id === production.brandId) ?? null;
  const shown = videoVoice(production.voice, brand, status?.narration?.engines ?? null);
  if (!shown) return null;
  const { offer } = shown;
  return (
    <div className="mt-2 text-xs">
      <p className="break-words text-muted-foreground">
        Voice: <span className="text-foreground">{shown.label}</span>
      </p>
      {offer && brand && (
        <>
          <Button variant="outline" size="sm" className="mt-1.5" disabled={busy || working || state.busy} aria-describedby="video-voice-note" onClick={() => void session.apply("Use the brand's voice", [{ op: "setVoice", voice: offer.voice }])}>
            Use {brandDisplayName(brand)}&apos;s voice
          </Button>
          <p id="video-voice-note" className="mt-1 break-words text-muted-foreground">
            {offer.label}.{" "}
            {narrated ? `The video is narrated again in it, within the narration budget${offer.paid ? ", and ElevenLabs bills those characters" : ""}. Scenes you edited or locked keep the narration they have.` : "It is used once the video has a narration budget."}
          </p>
        </>
      )}
    </div>
  );
}
