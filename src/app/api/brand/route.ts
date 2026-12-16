import { NextResponse } from "next/server";
import { getBrand, updateBrand } from "@/lib/brand";
import { dataErrorResponse } from "@/lib/api-errors";
import { pickBrandNarration, pickBrandUpdate } from "@/lib/api-input";

export async function GET() {
  try {
    const brand = await getBrand();
    return NextResponse.json(brand);
  } catch (err) {
    const dataError = dataErrorResponse(err);
    if (dataError) return dataError;
    throw err;
  }
}

export async function PUT(request: Request) {
  try {
    const body = await request.json();
    // The brand setup form posts the whole stored object back, timestamps
    // included. Only the configurable fields are carried across. A narration
    // default is held to the same rule as on /api/brands (#347): refused with a
    // reason, never silently dropped.
    const fields = pickBrandUpdate(body);
    const narration = pickBrandNarration(body, (await getBrand()).narration);
    if (!narration.ok) return NextResponse.json({ error: narration.error }, { status: 400 });
    if (narration.narration !== undefined) fields.narration = narration.narration;
    const updated = await updateBrand(fields);
    return NextResponse.json(updated);
  } catch (err) {
    const dataError = dataErrorResponse(err);
    if (dataError) return dataError;
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}
