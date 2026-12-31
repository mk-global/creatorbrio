"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useApp } from "@/components/app/AppContext";
import { SlideFace } from "@/components/library/ProjectFrame";
import { sampleSlideHtml } from "@/lib/format-samples";
import type { Brand, BrandConfig } from "@/types/brand";
import { DEFAULT_BRAND } from "@/types/brand";
import type { BrandSettings } from "@/lib/brand-file";
import { brandSaveTarget } from "@/lib/brand-save-target";
import { narrationFromForm, voiceFormOf, type VoiceForm } from "@/lib/brand-voice";
import { playbookFormOf, playbookFromForm, type PlaybookForm } from "@/lib/playbook-form";
import { cn } from "@/lib/utils";
import { moveComparison } from "@/lib/voice-auditions";
import { BrandFileActions } from "./BrandFileActions";
import { ColorFields, FontField, LogoField, StyleWords } from "./BrandFields";
import { BrandVoiceFields } from "./BrandVoiceFields";
import { PlaybookFields } from "./PlaybookFields";
import { ThumbnailFields } from "./ThumbnailFields";
import { VoiceAuditions } from "./VoiceAuditions";

/**
 * One brand's colours, fonts, logo, style words (#175), narration voice (#366)
 * and Video Playbook (#512), replacing the five-step brand dialog. It saves the whole brand, as
 * that dialog did, to the brand's own route; the server keeps only the fields
 * a person may set. Every design made after saving uses it; existing slides
 * are not redrawn, and a video keeps the voice and playbook it started with.
 * A brand file (#522) fills the same form, and is stored by the same save.
 */
export function BrandEditor({ existing }: { existing: Brand | null }) {
  const { reload, toast } = useApp();
  const router = useRouter();
  const [draft, setDraft] = useState<BrandConfig>(() => existing ?? { ...DEFAULT_BRAND, name: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [badColors, setBadColors] = useState<string[]>([]);
  const [voice, setVoice] = useState<VoiceForm>(() => voiceFormOf(existing?.narration));
  const [playbookForm, setPlaybookForm] = useState<PlaybookForm>(() => playbookFormOf(existing?.playbook));
  /** The last file imported, and how many were: what the form does not show comes from it instead of the stored brand. */
  const [imported, setImported] = useState<{ brand: BrandSettings; count: number } | null>(null);
  const isNew = existing === null;
  const base: BrandSettings | null = imported?.brand ?? existing;
  const lessons = base?.playbook?.lessons ?? [];
  const playbook = playbookFromForm(playbookForm, existing?.playbook);
  const narration = narrationFromForm(voice, base?.narration);
  const settings: BrandSettings | null =
    badColors.length === 0 && narration.ok && playbook.ok ? { ...draft, narration: narration.narration ?? undefined, playbook: { ...playbook.playbook, lessons } } : null;
  const canSave = draft.name.trim().length > 0 && badColors.length === 0 && narration.ok && playbook.ok && !saving;

  const fill = (brand: BrandSettings) => {
    const { name, colors, fonts, customFonts, logoPath, styleKeywords, thumbnails } = brand;
    setDraft((d) => ({ ...d, name, colors, fonts, customFonts, logoPath, styleKeywords, thumbnails }));
    setVoice(voiceFormOf(brand.narration));
    setPlaybookForm(playbookFormOf(brand.playbook));
    setBadColors([]);
    setError(null);
    setImported((last) => ({ brand, count: (last?.count ?? 0) + 1 }));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    const target = brandSaveTarget(isNew ? "create" : "edit", existing?.id);
    if (!target || !narration.ok || !playbook.ok) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(target.url, {
        method: target.method,
        headers: { "Content-Type": "application/json" },
        // No narration key at all when nothing is stored and none is set; null removes the stored one.
        // Lessons are sent only after an import, which replaces them: any other save leaves them alone.
        body: JSON.stringify({ ...draft, thumbnails: draft.thumbnails ?? null, narration: narration.narration ?? (existing?.narration ? null : undefined), playbook: playbook.playbook, ...(imported ? { lessons: lessons.map(({ text, example }) => ({ text, example })) } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as Brand & { error?: string };
      if (!res.ok) throw new Error(body.error || `Saving failed with status ${res.status}.`);
      if (isNew) moveComparison("new", body.id);
      // A new brand becomes the one new work uses, as it did before.
      await reload(isNew ? body.id : undefined);
      toast(isNew ? `Created ${body.name}. New projects use it.` : `Saved ${body.name}.`);
      router.push("/brands");
    } catch (err) {
      // Stay on the page so nothing typed is lost and the failure is visible.
      setError(err instanceof Error ? err.message : "The brand could not be saved.");
      setSaving(false);
    }
  };

  return (
    <div>
      <Link href="/brands" className="inline-flex min-h-8 items-center gap-1.5 text-[14px] font-medium text-graphite hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden="true" /> Brands
      </Link>
      <h1 className="type-title mt-3 break-words">
        {isNew ? "New brand" : existing.name.trim() ? `Edit ${existing.name.trim()}` : "Set up your brand"}
      </h1>
      <BrandFileActions settings={settings} stored={existing ?? undefined} isNew={isNew} onImport={fill} />

      <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,1fr)_380px]">
        <form className="space-y-9" onSubmit={(e) => void save(e)}>
          <section aria-labelledby="identity" className="space-y-4">
            <h2 id="identity" className="type-section">
              Identity
            </h2>
            <div>
              <label htmlFor="bname" className="mb-1.5 block text-[14px] font-semibold">
                Brand name
              </label>
              <input
                id="bname"
                className="field max-w-[420px]"
                value={draft.name}
                maxLength={120}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                required
                aria-describedby="bname-hint"
              />
              <p id="bname-hint" className="mt-1.5 text-[13px] text-graphite">
                Claude uses it on slides when a design calls for it, and the brand menu shows it.
              </p>
            </div>
            <LogoField value={draft.logoPath} onChange={(logoPath) => setDraft({ ...draft, logoPath })} />
          </section>

          <section aria-labelledby="colours">
            <h2 id="colours" className="type-section">
              Colours
            </h2>
            <ColorFields
              key={imported?.count ?? 0}
              colors={draft.colors}
              onChange={(key, value) => setDraft((d) => ({ ...d, colors: { ...d.colors, [key]: value } }))}
              onInvalidChange={setBadColors}
            />
          </section>

          <section aria-labelledby="type" className="space-y-4">
            <h2 id="type" className="type-section">
              Fonts
            </h2>
            <div className="grid max-w-[560px] gap-4 sm:grid-cols-2">
              <FontField id="font-heading" label="Headings" value={draft.fonts.heading} onChange={(heading) => setDraft((d) => ({ ...d, fonts: { ...d.fonts, heading } }))} />
              <FontField id="font-body" label="Text" value={draft.fonts.body} onChange={(body) => setDraft((d) => ({ ...d, fonts: { ...d.fonts, body } }))} />
            </div>
          </section>

          <section aria-labelledby="style">
            <h2 id="style" className="type-section">
              Style words
            </h2>
            <p className="mt-1 text-[14px] text-graphite">A few words Claude reads before every design.</p>
            <StyleWords words={draft.styleKeywords} onChange={(styleKeywords) => setDraft((d) => ({ ...d, styleKeywords }))} />
          </section>

          <section aria-labelledby="thumbnails">
            <h2 id="thumbnails" className="type-section">
              Thumbnails
            </h2>
            <p className="mt-1 max-w-[62ch] text-[14px] text-graphite">What this brand wants of its thumbnails, beside the colours, fonts and style words above.</p>
            <ThumbnailFields value={draft.thumbnails} onChange={(thumbnails) => setDraft((d) => ({ ...d, thumbnails }))} />
          </section>

          <section aria-labelledby="voice">
            <h2 id="voice" className="type-section">
              Narration voice
            </h2>
            <p className="mt-1 max-w-[62ch] text-[14px] text-graphite">
              The voice automatic production narrates this brand&apos;s videos with. A video keeps the voice it started with; one that started without a voice takes this one when it is next narrated.
            </p>
            <BrandVoiceFields form={voice} onChange={setVoice} stored={base?.narration} keptPronunciations={Object.keys(base?.narration?.pronunciations ?? {}).length} />
            <VoiceAuditions brandId={existing?.id ?? "new"} form={voice} pronunciations={base?.narration?.pronunciations} onChoose={setVoice} />
          </section>

          <section aria-labelledby="playbook">
            <h2 id="playbook" className="type-section">
              Video Playbook
            </h2>
            <p className="mt-1 max-w-[62ch] text-[14px] text-graphite">
              How this brand&apos;s videos tell a story. Every new video starts from it, so a short topic is enough; what you ask of one video comes first. Videos already made keep the playbook they started with.
            </p>
            <PlaybookFields
              brandId={existing?.id ?? null}
              form={playbookForm}
              onChange={setPlaybookForm}
              lessons={lessons}
              storedGraphics={base?.playbook?.graphics}
              onRemoveImported={
                imported ? (lesson) => setImported({ ...imported, brand: { ...imported.brand, playbook: { ...imported.brand.playbook, lessons: lessons.filter((l) => l !== lesson) } } }) : undefined
              }
            />
          </section>

          {error && (
            <p role="alert" className="rounded-lg bg-alert-bg px-4 py-3 text-[14px]">
              The brand wasn&apos;t saved: {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-rule pt-6">
            <button type="submit" className={cn("btn", isNew ? "btn-create" : "btn-primary")} disabled={!canSave}>
              {saving ? "Saving…" : isNew ? "Create brand" : "Save brand"}
            </button>
            <Link href="/brands" className="btn btn-ghost">
              Cancel
            </Link>
            {!draft.name.trim() ? (
              <span className="text-[13px] text-graphite">Give the brand a name to save it.</span>
            ) : badColors.length > 0 ? (
              <span className="text-[13px] text-alert">Fix the {badColors.join(", ").toLowerCase()} colour to save it.</span>
            ) : !narration.ok ? (
              <span className="text-[13px] text-alert">Fix the narration voice to save it.</span>
            ) : !playbook.ok ? (
              <span className="text-[13px] text-alert">Fix the playbook to save it: {playbook.error}.</span>
            ) : null}
          </div>
        </form>

        <aside aria-label="Preview" className="lg:sticky lg:top-10 lg:self-start">
          <p className="text-[14px] font-semibold">Preview</p>
          <p className="text-[13px] text-graphite">Updates as you edit. Claude designs each project from scratch; these only show your colours and fonts.</p>
          <div className="mt-4 flex items-end gap-4">
            <div className="paper aspect-[4/5] w-[58%]">
              <SlideFace html={sampleSlideHtml("instagram-carousel", draft)} aspectRatio="4:5" title="Carousel preview" />
            </div>
            <div className="paper aspect-[9/16] w-[36%]">
              <SlideFace html={sampleSlideHtml("reel-cover", draft)} aspectRatio="9:16" title="Reel cover preview" />
            </div>
          </div>
          <div className="paper mt-4 aspect-[4/5] w-[58%]">
            <SlideFace html={sampleSlideHtml("linkedin-document", draft)} aspectRatio="4:5" title="Document preview" />
          </div>
        </aside>
      </div>
    </div>
  );
}
