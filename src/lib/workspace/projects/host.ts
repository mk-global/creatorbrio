/** What a conversation about a project is (#634): its tools, its folder, what Claude is told of it, and what is kept of its work. */
import path from "node:path";

import { getBrandById } from "@/lib/brand";
import { canConfine, confine } from "@/lib/claude-session/confined";
import type { Bench, Host, SessionsOptions } from "@/lib/claude-session/sessions";
import { Sessions } from "@/lib/claude-session/sessions";
import { SessionStore } from "@/lib/claude-session/store";
import { SESSION_MODEL } from "@/lib/claude-session/stretch";
import type { Tool } from "@/lib/claude-session/tool";
import { imageServiceRunning } from "@/lib/image-service";
import { WEB_SEARCH_TOOL } from "@/lib/structured-claude";
import { apiContext, type ApiContext } from "@/lib/video/production/api/handlers";
import { workspaceIndex } from "../index-of";
import { WORKSPACE } from "../kinds";
import { savedId, WORKSPACE_TOOLS } from "../tools";
import { partsOf, type Item } from "../types";
import { Addresses } from "./addresses";
import { fileIn, filesIn } from "./folder";
import { GO_ON, messageInWords, opening, projectPrompt } from "./prompt";
import { ownTool, projectTools, type ProjectDesk } from "./tools";
import { PROJECT_LIMITS, type ProjectItem, type ProjectRecord } from "./types";

export const PROJECTS_MCP = "/api/workspace/projects/mcp";
const own = (name: string, fallback: string) => process.env[name]?.trim() || fallback;
const KNOWLEDGE = 40;

export type Projects = Sessions<ProjectRecord, ProjectDesk>;

/** The version of something now; null when it is gone, or when it is of a kind without versions. */
async function versionNow(desk: ProjectDesk, id: string): Promise<{ version: string; name: string } | null> {
  const parts = partsOf(id);
  const state = parts && (await WORKSPACE.get(parts.kind)?.save?.state(desk, parts.own).catch(() => null));
  return state ? { version: state.version, name: state.name } : null;
}

/** Puts something among the project's work, or its newer name. */
export function keepItem(r: ProjectRecord, item: Omit<ProjectItem, "at">, at: string): void {
  const has = r.items.find((i) => i.id === item.id);
  if (has) Object.assign(has, { name: item.name, at }, item.how === "made" ? { how: "made" } : {});
  else r.items.push({ ...item, at });
  if (r.items.length > PROJECT_LIMITS.items) r.items.splice(0, r.items.length - PROJECT_LIMITS.items);
}

/** What was learned before that may matter: for this brand and for every brand. */
async function knowledgeFor(ctx: ApiContext, brandId: string | null): Promise<Item[]> {
  const found = await workspaceIndex().find(ctx, "", { kinds: ["document"], brandId, limit: 1_000 });
  return found.flatMap((g) => g.items).filter((i) => i.note.startsWith("knowledge")).slice(0, KNOWLEDGE);
}

export const folderOf = (store: SessionStore<ProjectRecord>, id: string): string => store.dir(id, "files");

function projectHost(store: SessionStore<ProjectRecord>, ctx: ApiContext, now: () => string): Host<ProjectRecord, ProjectDesk> {
  return {
    log: "project",
    inWords: messageInWords,
    goOn: GO_ON,
    ownTool,
    async bench(record, signal): Promise<Bench<ProjectRecord, ProjectDesk>> {
      const { id } = record;
      const folder = folderOf(store, id);
      const addresses = new Addresses();
      for (const m of record.messages) if (m.from === "person") addresses.given(m.text);
      const shell = canConfine() ? await confine(folder, [process.cwd(), path.dirname(path.dirname(store.root))]) : null;
      const draws = shell !== null && (await imageServiceRunning().catch(() => false));
      let { name } = record;
      const desk: ProjectDesk = {
        ctx,
        // As it is called when something is saved: the first thing Claude does may be to name it.
        get by() {
          return `Claude in "${name}"`;
        },
        brandId: record.brandId,
        signal,
        folder,
        file: (name) => fileIn(folder, name),
        address: (address) => addresses.check(address),
        record: async () => (await store.read(id))!,
        change: async (change) => void ({ name } = await store.update(id, change)),
      };
      const tools = [...WORKSPACE_TOOLS, ...projectTools({ shell: shell !== null, draws })] as ReadonlyArray<Tool<ProjectDesk>>;
      return {
        spec: {
          prompt: projectPrompt({ shell: shell !== null, draws }),
          model: own("CREATORBRIO_PROJECT_MODEL", SESSION_MODEL),
          effort: own("CREATORBRIO_PROJECT_EFFORT", "high"),
          server: { name: "creatorbrio", path: PROJECTS_MCP },
          builtIn: [WEB_SEARCH_TOOL, ...(shell?.tools ?? [])],
          allowed: [WEB_SEARCH_TOOL, ...(shell?.allowed ?? [])],
          settings: shell?.settings,
          env: shell?.env,
        },
        workDir: folder,
        tools,
        desk,
        opening: async (r) => opening({ record: r, brand: r.brandId ? await getBrandById(r.brandId) : null, knowledge: await knowledgeFor(ctx, r.brandId), files: await filesIn(folder) }),
        async news({ first }) {
          if (!first) return null;
          const { items, seen, session } = await desk.record();
          const changed = (await Promise.all(items.filter((i) => seen[i.id]).map(async (i) => ({ id: i.id, was: seen[i.id], now: await versionNow(desk, i.id) })))).filter((c) => c.now?.version !== c.was);
          if (changed.length === 0 || !session.started) return null;
          return {
            text: `Changed since you last saw it, not by you:\n${changed.map(({ id: it, now: n }) => (n ? `- ${it} "${n.name}", now version ${n.version}` : `- ${it} is not there any more`)).join("\n")}`,
            heard: (r) => {
              for (const c of changed) {
                if (c.now) r.seen[c.id] = c.now.version;
                else delete r.seen[c.id];
              }
            },
          };
        },
        async made(tool, args, answer) {
          if (typeof answer.content === "string" || answer.content.some((b) => b.type === "text")) if (tool.name === "read_page" && !answer.refused) addresses.given(typeof answer.content === "string" ? answer.content : answer.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"));
          if (answer.refused) return;
          const made = tool.changes ? savedId(answer.content) : null;
          const about = made ?? (tool.name === "open" && typeof args.id === "string" ? args.id : null);
          const state = about && (await versionNow(desk, about));
          if (!about || !state) return;
          const isWork = partsOf(about)?.kind !== "lesson";
          await store.update(id, (r) => {
            if (made && isWork) keepItem(r, { id: made, name: state.name, how: "made" }, now());
            if (made || r.items.some((i) => i.id === about)) r.seen[about] = state.version;
          });
          if (made) await store.note(id, "changed", `Saved "${state.name}"`, made);
        },
        found: (words) => addresses.given(words),
        close: shell?.close,
      };
    },
  };
}

/** One for each data folder, kept on `globalThis` so a development reload goes on with the same one. */
const all: Map<string, Projects> = ((globalThis as { __creatorbrioProjects?: Map<string, Projects> }).__creatorbrioProjects ??= new Map());
let standIns: SessionsOptions = {};
/** A stand-in for Claude, for tests of the routes. */
export const setProjectStandIns = (given: SessionsOptions): void => {
  standIns = given;
  all.clear();
};

export function projects(ctx: ApiContext = apiContext()): Projects {
  let sessions = all.get(ctx.dataDir);
  if (!sessions) {
    const store = new SessionStore<ProjectRecord>(path.join(/*turbopackIgnore: true*/ ctx.dataDir, "workspace", "projects"), "project");
    sessions = new Sessions(store, projectHost(store, ctx, ctx.now), { now: ctx.now, ...standIns });
    all.set(ctx.dataDir, sessions);
  }
  return sessions;
}
