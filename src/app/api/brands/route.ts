import { NextResponse } from "next/server";
import { listBrands, createBrand } from "@/lib/brand";
import { dataErrorResponse } from "@/lib/api-errors";
import { pickBrandNarration, pickBrandUpdate } from "@/lib/api-input";
import { pickBrandThumbnails } from "@/lib/brand-thumbnails";
import { pickBrandLessons, pickBrandPlaybook } from "@/lib/video-playbook";

export async function GET() {
  try {
    const { brands, defaultBrandId } = await listBrands();
    return NextResponse.json({ brands, defaultBrandId });
  } catch (err) {
    const dataError = dataErrorResponse(err);
    if (dataError) return dataError;
    throw err;
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    // Only the configurable fields; the id and timestamps are server-owned.
    const fields = pickBrandUpdate(body);
    const narration = pickBrandNarration(body);
    if (!narration.ok) return NextResponse.json({ error: narration.error }, { status: 400 });
    if (narration.narration !== undefined) fields.narration = narration.narration;
    const playbook = pickBrandPlaybook(body);
    if (!playbook.ok) return NextResponse.json({ error: playbook.error }, { status: 400 });
    if (playbook.playbook !== undefined) fields.playbook = playbook.playbook;
    const thumbnails = pickBrandThumbnails(body);
    if (!thumbnails.ok) return NextResponse.json({ error: thumbnails.error }, { status: 400 });
    if (thumbnails.thumbnails !== undefined) fields.thumbnails = thumbnails.thumbnails;
    const lessons = pickBrandLessons(body);
    if (!lessons.ok) return NextResponse.json({ error: lessons.error }, { status: 400 });
    if (lessons.lessons !== undefined) fields.lessons = lessons.lessons;
    if (!fields.name?.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }
    const brand = await createBrand({ ...fields, name: fields.name.trim() });
    return NextResponse.json(brand, { status: 201 });
  } catch (err) {
    const dataError = dataErrorResponse(err);
    if (dataError) return dataError;
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}
