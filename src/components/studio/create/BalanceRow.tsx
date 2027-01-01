import { MixFields } from "@/components/brands/MixFields";
import { mixFormOf, type MixForm } from "@/lib/playbook-form";
import { guidesBalance, mixFor, PICTURE_LABELS, STARTER_PLAYBOOK } from "@/lib/video-playbook";
import { BALANCES, balanceFor, type DialoguePreference } from "@/lib/video/studio/creative-presets";
import { PICTURE_KEYS, type VideoPlaybook } from "@/types/playbook";
import { Row, Segmented } from "./SummaryParts";

/**
 * How a video from footage divides its time (#514): the brand's balance, a
 * simple other one, or numbers typed for this video, with what it comes to at
 * the chosen length, while that can be used. It belongs to this video only;
 * the brand never changes.
 */
export function BalanceRow({ choice, own, playbook, seconds, onChange }: { choice: DialoguePreference; own: MixForm | null; playbook: VideoPlaybook | null; seconds: number | null; onChange: (next: { dialogue: DialoguePreference; mix?: MixForm }) => void }) {
  const custom = choice === "custom" && own !== null;
  const balance = balanceFor(choice, playbook, own);
  const mix = balance.ok ? balance.mix : null;
  const time = mix && seconds !== null && mixFor(mix, seconds);
  const fromBrand = guidesBalance(playbook);
  const pictures = mix?.pictures && PICTURE_KEYS.filter((k) => mix.pictures![k] > 0).map((k) => ({ key: k, label: PICTURE_LABELS[k], percent: mix.pictures![k] }));
  return (
    <Row label="Balance">
      <Segmented<DialoguePreference> name="Balance" options={fromBrand ? [{ id: "brand", label: "Playbook" }, ...BALANCES] : BALANCES} columns={fromBrand} value={choice} onChange={(dialogue) => onChange({ dialogue })} />
      {time && (
        <p className="mt-2 text-[13px] text-graphite">
          About {time.dialogue} s of dialogue, {time.breathing} s of breathing room and {time.narration} s of narration{custom ? ", for this video only" : choice === "brand" ? ", as this brand prefers" : ""}.
        </p>
      )}
      {balance.ok && !mix && <p className="mt-2 text-[13px] text-graphite">{choice === "brand" ? "As this brand’s playbook describes it. It sets no numbers." : "As the story needs: nothing is set."}</p>}
      {pictures && !custom && (
        <ul aria-label="What is on screen" className="mt-1.5 text-[13px] text-graphite">
          {pictures.map((p) => (
            <li key={p.key} className="flex justify-between gap-3">
              <span className="min-w-0">{p.label}</span>
              <span className="tabular-nums">{p.percent}%</span>
            </li>
          ))}
        </ul>
      )}
      {!balance.ok && <p className="mt-2 text-[13px] text-alert">Fix the numbers: {balance.error}.</p>}
      {custom ? (
        <div className="mt-3 border-t border-rule pt-3 text-ink">
          <MixFields id="video-mix" form={own} onChange={(form) => onChange({ dialogue: "custom", mix: form })} narrow />
        </div>
      ) : (
        // The numbers start from the balance on screen, so the person changes one and not all of them.
        <button type="button" className="btn btn-ghost btn-sm mt-2 -ml-3" onClick={() => {
            onChange({ dialogue: "custom", mix: mixFormOf(mix ?? STARTER_PLAYBOOK.mix) });
            // The button is replaced by the fields, so the keyboard goes on in the first of them.
            requestAnimationFrame(() => document.getElementById("video-mix-dialogue-seconds")?.focus());
          }}>
          Set my own numbers
        </button>
      )}
    </Row>
  );
}
