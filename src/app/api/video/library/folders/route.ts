import { addFolder, listFolders } from "@/lib/video/library/folders-api";

/** A person reads the indexed folders and their progress. */
export async function GET(request: Request) {
  return listFolders(request);
}

/** A person indexes a folder of videos into a collection, in place. */
export async function POST(request: Request) {
  return addFolder(request);
}
