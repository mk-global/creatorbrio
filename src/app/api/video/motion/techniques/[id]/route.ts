import { editTechnique, removeTechnique } from "@/lib/video/motion/techniques-api";

type Params = { params: Promise<{ id: string }> };

/** A person renames or marks a technique the library describes. */
export async function PUT(request: Request, { params }: Params) {
  return editTechnique(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return removeTechnique(request, (await params).id);
}
