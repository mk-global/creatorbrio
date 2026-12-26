"use client";

/** Naming a public YouTube video to learn from (#530). */
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { useAppStatus } from "@/components/app/useAppStatus";
import { useStudioApi } from "../../workspace";
import { problemOf } from "../useMotion";
import { NeedsGemini } from "./NeedsGemini";

export function AddressForm({ onChosen }: { onChosen: (id: string, atUs: number | null) => void }) {
  const api = useStudioApi();
  const status = useAppStatus();
  const [address, setAddress] = useState("");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setOpening(true);
    setError(null);
    try {
      const { reference, atUs } = await api.addPublicReference(address);
      onChosen(reference.id, atUs);
    } catch (e) {
      setError(problemOf(e));
      setOpening(false);
    }
  };
  return (
    <form
      className="panel p-5 sm:p-6"
      aria-labelledby="name-video"
      onSubmit={(e) => {
        e.preventDefault();
        if (address.trim() && !opening) void open();
      }}
    >
      <h2 id="name-video" className="text-[17px] font-semibold text-ink">
        Name a video on YouTube
      </h2>
      <p className="mt-1 text-[14px] text-graphite">A public one, not unlisted. It is watched where it is and never downloaded. If you have the video as a file, choose that instead: it is studied more closely.</p>
      {status?.webVideos?.configured === false ? (
        <NeedsGemini />
      ) : (
        <>
          <label htmlFor="video-address" className="mt-4 block text-[14px] font-medium text-ink">
            Its address
          </label>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <input
              id="video-address"
              value={address}
              maxLength={2_000}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                setAddress(e.target.value);
                setError(null);
              }}
              placeholder="https://www.youtube.com/watch?v="
              className="field min-w-0 flex-1 basis-[220px] !text-[14px]"
            />
            <button type="submit" className="btn btn-primary" disabled={!address.trim() || opening}>
              {opening && <Loader2 className="size-4 animate-spin" aria-hidden />}
              Use it
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-3 text-[14px] text-alert">
              {error}
            </p>
          )}
        </>
      )}
    </form>
  );
}
