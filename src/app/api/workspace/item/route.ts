import { readItem, removeItem, writeItem } from "@/lib/workspace/item-api";

export const GET = readItem;
export const PUT = writeItem;
/** A document or a picture, deleted by the person. */
export const DELETE = removeItem;
