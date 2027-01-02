"use client";

import { useEffect, useMemo, useState } from "react";

import { StudioApi } from "@/lib/video/studio/api";
import { mediaLabel, usableAsMusic } from "@/lib/video/studio/media-placement";
import type { MediaView } from "@/lib/video/studio/types";
import type { PlaybookMusic } from "@/types/playbook";

const label = "mb-1.5 block text-[14px] font-semibold";

/**
 * The music a brand's videos have (#559): a file the creator brought to the
 * media library and may use. A video takes it when it is made, like the rest
 * of the playbook.
 */
export function BrandMusicField({ music, onChange }: { music: PlaybookMusic | null; onChange: (music: PlaybookMusic | null) => void }) {
  const api = useMemo(() => new StudioApi(), []);
  const [files, setFiles] = useState<MediaView[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    api.listMedia().then(
      (all) => current && setFiles(all.filter(usableAsMusic).reverse()),
      () => current && setFailed(true)
    );
    return () => {
      current = false;
    };
  }, [api]);
  const gone = music !== null && files !== null && !files.some((f) => f.mediaId === music.mediaId);
  return (
    <div className="mt-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="playbook-music" className={label}>Music</label>
          <select
            id="playbook-music"
            className="field"
            value={music?.mediaId ?? ""}
            aria-describedby="playbook-music-hint"
            onChange={(e) => {
              const file = files?.find((f) => f.mediaId === e.target.value);
              onChange(file ? { mediaId: file.mediaId, name: mediaLabel(file.originalName), level: music?.level ?? "quiet" } : null);
            }}
          >
            <option value="">No music</option>
            {music && !files?.some((f) => f.mediaId === music.mediaId) && <option value={music.mediaId}>{music.name}</option>}
            {files?.map((f) => (
              <option key={f.mediaId} value={f.mediaId}>
                {mediaLabel(f.originalName)}
              </option>
            ))}
          </select>
        </div>
        {music && (
          <div>
            <label htmlFor="playbook-music-level" className={label}>Under the narrator</label>
            <select id="playbook-music-level" className="field" value={music.level} onChange={(e) => onChange({ ...music, level: e.target.value as PlaybookMusic["level"] })}>
              <option value="quiet">Quiet</option>
              <option value="present">Present</option>
            </select>
          </div>
        )}
      </div>
      <p id="playbook-music-hint" className={`mt-1.5 text-[13px] ${gone || failed ? "text-alert" : "text-graphite"}`}>
        {failed
          ? "Your media library could not be read, so no other file can be chosen now."
          : gone
            ? "This file is not in your media library on this computer. Import it again in a video's Media tab, or choose another."
            : files?.length === 0 && !music
              ? "Import a file you may use in a video's Media tab, and it can be chosen here."
              : "A file you may use, from your media library. Claude is told of it for every video of this brand, and decides where it plays."}
      </p>
    </div>
  );
}
