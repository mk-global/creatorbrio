import { endConnection, makeConnection, readConnection } from "@/lib/workspace/connection-api";

export const GET = readConnection;
/** Makes a new key, which ends the one there was, and shows it once. */
export const POST = makeConnection;
export const DELETE = endConnection;
