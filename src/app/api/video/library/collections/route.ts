import { createCollection, listCollections } from "@/lib/video/library/collections-api";

/** A person lists the source library's collections. */
export async function GET(request: Request) {
  return listCollections(request);
}

/** A person creates a collection with its rights basis. */
export async function POST(request: Request) {
  return createCollection(request);
}
