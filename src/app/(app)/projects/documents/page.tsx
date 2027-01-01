"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ProjectsSwitch } from "@/components/library/ProjectsSwitch";
import { KeptItem } from "@/components/workspace/KeptItem";
import { KeptList } from "@/components/workspace/KeptList";

/** The words and pictures CreatorBrio keeps (#630), and one of them with `?item=`. */
function Documents() {
  const id = useSearchParams().get("item");
  if (id) return <KeptItem key={id} id={id} />;
  return (
    <div>
      <h1 className="type-title">Projects</h1>
      <p className="mt-2 text-graphite">Scripts, notes, research and pictures, for every brand.</p>
      <ProjectsSwitch at="/projects/documents" />
      <div className="mt-8">
        <KeptList />
      </div>
    </div>
  );
}

export default function DocumentsPage() {
  return (
    <Suspense>
      <Documents />
    </Suspense>
  );
}
