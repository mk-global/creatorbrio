import type { MediaRegistry } from "@/lib/video/media/registry";
import { CollectionStore } from "@/lib/video/media/collections";
import { readLibrarySnapshot } from "./snapshot";
import { createSourceLibrary } from "./source-library";
import type { SourceLibrary } from "@/types/source-library";

/** The libraries in use, by what they hold: everything reading one collection reads the same one. */
const inUse = new Map<string, WeakRef<SourceLibrary>>();

/** The source library holding one collection as the registry has it now (#471): the collection's record and its media's analyses. A collection no longer stored reads as an empty library. */
export async function readCollectionLibrary(media: MediaRegistry, collectionId: string): Promise<SourceLibrary> {
  const collection = await new CollectionStore(media).get(collectionId);
  const read = createSourceLibrary(await readLibrarySnapshot(media, collection ? [collection] : []));
  for (const [version, held] of inUse) if (!held.deref()) inUse.delete(version);
  const same = inUse.get(read.version)?.deref();
  if (!same) inUse.set(read.version, new WeakRef(read));
  return same ?? read;
}
