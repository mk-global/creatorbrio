/**
 * `/api/video/motion/techniques/[id]` (#608): a person renames, marks or
 * deletes a technique the library describes. They are read with the library
 * itself (`listLibrary`), and their words are corrected where they were read
 * (`correctReference`).
 */
import { authorize } from "@/lib/video/production/api/handlers";
import { okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { answering, refuse, words } from "./requests";
import { changeTechnique, deleteTechnique } from "./technique-store";

/** `{ name?, favourite? }`. */
export function editTechnique(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const f = selectFields(await readJsonObject(request), [], ["name", "favourite"]);
    if (f.favourite !== undefined && typeof f.favourite !== "boolean") throw refuse("favourite is true or false");
    const name = f.name === undefined ? undefined : words(f.name, "the name", 80);
    const technique = await changeTechnique(id, (t) => {
      if (name !== undefined) t.name = name;
      if (typeof f.favourite === "boolean") t.favourite = f.favourite;
    });
    return okResponse({ technique });
  });
}

export function removeTechnique(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    await deleteTechnique(id);
    return okResponse({ deleted: true });
  });
}
