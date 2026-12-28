import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MediaRegistry } from "@/lib/video/media/registry";
import { toolPath } from "@/lib/video/media/tools";
import { silences, watchVideo } from "@/lib/video/assistant/watch";

// What a finished draft is watched as (#584), from a real file where a real render is: the server's own data folder.
const run = promisify(execFile);
let dir: string;
beforeEach(async () => void (dir = await mkdtemp(path.join(tmpdir(), "watch-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("watching a finished video (#584)", () => {
  it.skipIf(!toolPath("ffmpeg") || !toolPath("ffprobe"))("reads a render in CreatorBrio's own data folder, which a person may not choose, with its pictures and where nothing is heard", async () => {
    const registry = new MediaRegistry({ dataDir: dir });
    const folder = path.join(dir, "video-renders", "auto-1", "render-1");
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, "video.mp4");
    // Two seconds of a tone, then three of silence.
    await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=5", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-af", "apad=whole_dur=5", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", file]);
    await expect(registry.inspectVideo(file)).rejects.toMatchObject({ code: "inside_data_directory" });

    const blocks = await watchVideo(file, new AbortController().signal);
    expect(blocks[0]).toMatchObject({ type: "text", text: expect.stringMatching(/THE FINISHED VIDEO, 0:05\.0 long[\s\S]*Nothing at all is heard: 0:0[12]\.\d-0:05\.\d/) });
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("calls only what lasts longer than a breath silence", () => {
    expect(silences([-20, -60, -20, -60, -60, -60, -20, -70, -70])).toEqual(["0:01.5-0:03.0", "0:03.5-0:04.5"]);
  });
});
