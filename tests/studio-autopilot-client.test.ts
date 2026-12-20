/**
 * The Studio's calls for automatic production (#284): each uses its route's
 * method and path, sends the Studio header and a JSON body where the route
 * takes one, and returns the run the route answers with.
 */
import { describe, expect, it } from "vitest";

import { STUDIO_HEADER, StudioApi } from "@/lib/video/studio/api";

const RUN = { state: "idle", reason: null, active: false, passes: 1, budget: { capUsd: 2, spentUsd: 0.04, uncertainUsd: 0, narrationCharacters: 0, narrationUncertainCharacters: 0, otherPaidUsd: 0, estimate: true }, report: null };

function recording(answer: unknown) {
  const sent: { method: string; url: string; body: unknown; header: string | null }[] = [];
  const api = new StudioApi(async (input, init) => {
    const headers = new Headers(init?.headers);
    sent.push({ method: init?.method ?? "GET", url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined, header: headers.get(STUDIO_HEADER.name) });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { api, sent };
}

describe("automatic production through the Studio's API client", () => {
  it("starts a run with POST and returns the new production and its run", async () => {
    const { api, sent } = recording({ status: "started", productionId: "auto-1", run: RUN });
    const started = await api.startAutopilot({ instruction: "Explain sleep", format: "youtube", brandId: "default", budgetUsd: 2 });
    expect(started).toMatchObject({ productionId: "auto-1", run: RUN });
    expect(sent).toEqual([{ method: "POST", url: "/api/video/autopilot", body: { instruction: "Explain sleep", format: "youtube", brandId: "default", budgetUsd: 2 }, header: STUDIO_HEADER.value }]);
  });

  it("reads, stops, resumes and re-budgets with each route's method and path, unwrapping the run", async () => {
    const { api, sent } = recording({ run: RUN });
    expect(await api.autopilot("auto/1")).toEqual(RUN);
    expect(await api.stopAutopilot("auto/1")).toEqual(RUN);
    expect(await api.resumeAutopilot("auto/1")).toEqual(RUN);
    expect(await api.setAutopilotBudget("auto/1", 5)).toEqual(RUN);
    expect(await api.retryAutopilotNarration("auto/1", "scene-2")).toEqual(RUN);
    expect(sent.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: "GET", url: "/api/video/productions/auto%2F1/autopilot", body: undefined },
      { method: "POST", url: "/api/video/productions/auto%2F1/autopilot/stop", body: {} },
      { method: "POST", url: "/api/video/productions/auto%2F1/autopilot/resume", body: {} },
      { method: "PUT", url: "/api/video/productions/auto%2F1/autopilot/budget", body: { capUsd: 5 } },
      { method: "POST", url: "/api/video/productions/auto%2F1/autopilot/retry-narration", body: { sceneId: "scene-2" } },
    ]);
    expect(sent.every((s) => s.header === STUDIO_HEADER.value)).toBe(true);
  });

  it("lists the source library's collections and starts a run from one, sending its id (#494)", async () => {
    const collection = { id: "film-a", title: "Film A", mediaIds: ["m1"], rights: { use: "publishable" } };
    const listing = recording({ collections: [collection] });
    expect(await listing.api.listCollections()).toEqual([collection]);
    expect(listing.sent).toEqual([{ method: "GET", url: "/api/video/library/collections", body: undefined, header: STUDIO_HEADER.value }]);
    const { api, sent } = recording({ status: "started", productionId: "auto-2", run: RUN });
    await api.startAutopilot({ instruction: "Explain the scene", format: "youtube", collectionId: "film-a" });
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/video/autopilot", body: { instruction: "Explain the scene", format: "youtube", collectionId: "film-a" } });
  });

  it("returns null for a production made by hand", async () => {
    const { api } = recording({ run: null });
    expect(await api.autopilot("prod-1")).toBeNull();
  });
});
