import { NextResponse } from "next/server";
import { removeBrandLesson } from "@/lib/brand";
import { dataErrorResponse } from "@/lib/api-errors";

/** Forgets one of a brand's lessons (#512). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; lessonId: string }> }) {
  const { id, lessonId } = await params;
  try {
    if (!(await removeBrandLesson(id, lessonId))) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ removed: true });
  } catch (err) {
    const dataError = dataErrorResponse(err);
    if (dataError) return dataError;
    throw err;
  }
}
