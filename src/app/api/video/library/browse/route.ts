import { browseFolders } from "@/lib/video/library/folders-api";

/** A person looks through this computer's drives and folders for one to index. */
export async function GET(request: Request) {
  return browseFolders(request);
}
