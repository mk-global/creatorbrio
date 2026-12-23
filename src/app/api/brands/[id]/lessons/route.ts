import { NextResponse } from "next/server";
import { addBrandLesson } from "@/lib/brand";
import { dataErrorResponse } from "@/lib/api-errors";
import { lessonProblem, PLAYBOOK_LIMITS } from "@/lib/video-playbook";

/** Keeps one lesson from a video for the brand's next ones (#512). Videos already made are not changed. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const body = (await request.json()) as { text?: unknown; example?: unknown } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : body?.text;
    const example = typeof body?.example === "string" ? body.example.trim() || undefined : body?.example;
    const problem = lessonProblem({ text, example });
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const lesson = await addBrandLesson(id, { text: text as string, ...(example === undefined ? {} : { example: example as string }) });
    if (lesson === null) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (lesson === "full") return NextResponse.json({ error: `This brand keeps ${PLAYBOOK_LIMITS.lessons} lessons already. Remove one on the Brands screen first.` }, { status: 409 });
    return NextResponse.json(lesson, { status: 201 });
  } catch (err) {
    const dataError = dataErrorResponse(err);
    if (dataError) return dataError;
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}
