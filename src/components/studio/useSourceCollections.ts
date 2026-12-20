"use client";

/**
 * The source library's collections, for the start form's Source field (#494).
 * A list that cannot be read is an answer too: the form then offers only web
 * research and says why.
 */
import { useEffect, useState } from "react";

import type { SourceCollectionView } from "@/lib/video/studio/types";
import { useStudioApi } from "./workspace";

export type SourceCollections = { status: "loading" } | { status: "ready"; collections: SourceCollectionView[] } | { status: "error" };

export function useSourceCollections(): SourceCollections {
  const api = useStudioApi();
  const [state, setState] = useState<SourceCollections>({ status: "loading" });
  useEffect(() => {
    let current = true;
    api.listCollections().then(
      (collections) => current && setState({ status: "ready", collections }),
      () => current && setState({ status: "error" })
    );
    return () => {
      current = false;
    };
  }, [api]);
  return state;
}
