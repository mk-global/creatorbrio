/** Making thumbnails as the page asks for it (#614). */
import type { Design } from "@/lib/video/thumbnails/make/design";
import type { Asset, DesignTemplate, Part, Project, ProjectCard } from "@/lib/video/thumbnails/make/project";
import type { StudioApi } from "./api";

const AT = "/api/video/thumbnails/make";
const of = (id: string, ...rest: string[]) => [AT, id, ...rest].map((p, i) => (i === 0 ? p : encodeURIComponent(p))).join("/");

export interface MakingList {
  projects: ProjectCard[];
  templates: DesignTemplate[];
  /** The local image service answers, so new pictures can be made. */
  makes: boolean;
  /** This computer can cut a subject out of its background. */
  cuts: boolean;
}
export interface Begin {
  words?: string;
  title?: string;
  titleLocked?: boolean;
  script?: string;
  video?: string;
  productionId?: string;
  collectionId?: string;
  templateId?: string;
  patternIds?: string[];
  brandId?: string | null;
}
export type ConceptAction =
  | { action: "ask"; words: string; layerId?: string }
  | { action: "undo" | "redo" | "copy" | "remove" }
  | { action: "go_to"; versionId: string }
  | { action: "title"; title: string }
  | { action: "rename"; name: string }
  | { action: "keep"; turnId: string };
export type TakePicture = { from: string; cut?: boolean; part?: Part } | { moment: number } | { mediaId: string; frameUs?: number } | { make: string; style?: string };

type One = { project: Project };
export const makingCalls = (api: StudioApi) => ({
  list: () => api.call<MakingList>("GET", AT),
  begin: async (begin: Begin) => (await api.call<One>("POST", AT, begin)).project,
  read: async (id: string) => (await api.call<One>("GET", of(id))).project,
  edit: async (id: string, change: Partial<Begin> & { name?: string; rework?: string | null }) => (await api.call<One>("PUT", of(id), change)).project,
  forget: (id: string) => api.call("DELETE", of(id)),
  work: async (id: string, work: { action: "make"; count?: number; words?: string } | { action: "go_on" | "stop" }) => (await api.call<One>("POST", of(id, "work"), work)).project,
  upload: (id: string, file: File) => api.upload<One & { asset: Asset }>(`${of(id, "pictures")}?name=${encodeURIComponent(file.name)}`, file),
  take: (id: string, what: TakePicture) => api.call<One & { asset: Asset }>("POST", of(id, "pictures"), what),
  addConcept: async (id: string, templateId?: string) => (await api.call<One>("POST", of(id, "concepts"), templateId ? { templateId } : {})).project,
  save: async (id: string, conceptId: string, design: Design, from: string, said: string) => (await api.call<One>("PUT", of(id, "concepts", conceptId), { design, from, said })).project,
  change: async (id: string, conceptId: string, action: ConceptAction) => (await api.call<One>("POST", of(id, "concepts", conceptId), action)).project,
  picture: (id: string, conceptId: string, width: number, format: "jpeg" | "png") => api.file(`${of(id, "concepts", conceptId, "picture")}?width=${width}&format=${format}`),
  keepTemplate: async (projectId: string, conceptId: string, name: string) => (await api.call<{ template: DesignTemplate }>("POST", `${AT}/templates`, { projectId, conceptId, name })).template,
  renameTemplate: (id: string, name: string) => api.call("PUT", `${AT}/templates/${encodeURIComponent(id)}`, { name }),
  dropTemplate: (id: string) => api.call("DELETE", `${AT}/templates/${encodeURIComponent(id)}`),
});
export type MakingCalls = ReturnType<typeof makingCalls>;
