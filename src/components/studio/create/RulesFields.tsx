"use client";

/**
 * A creator's rules for their videos (#622), for a brand and for one video:
 * what must hold, what they prefer and what is only an idea, in their own
 * words. One that is about how the time is shared can carry a figure, which
 * is then counted on the finished video.
 */
import { Plus, X } from "lucide-react";

import { newRule, type RuleForm } from "@/lib/rules-form";
import { MEASURE_LABELS, RULE_LIMITS, STRENGTH_LABELS } from "@/lib/video/director/rules";
import { RULE_MEASURES, RULE_STRENGTHS, type RuleMeasure, type RuleStrength } from "@/types/playbook";

const EXAMPLES = ["No music with singing.", "The narrator carries the story; the film's own dialogue only where it says it better.", "Leave room to breathe after a strong line."];

export function RulesFields({ id, rules, onChange, hint }: { id: string; rules: readonly RuleForm[]; onChange: (rules: RuleForm[]) => void; hint: string }) {
  const set = (at: number, next: Partial<RuleForm>) => onChange(rules.map((r, i) => (i === at ? { ...r, ...next } : r)));
  const add = () => {
    onChange([...rules, newRule(rules)]);
    requestAnimationFrame(() => document.getElementById(`${id}-rule-${rules.length}`)?.focus());
  };
  return (
    <div>
      <p className="text-[13px] text-graphite">{hint}</p>
      {rules.length > 0 && (
        <ul className="mt-3 space-y-3">
          {rules.map((r, i) => (
            <li key={r.id} className="rounded-[10px] bg-sheet p-3 shadow-[inset_0_0_0_1px_var(--color-rule)]">
              <div className="flex items-start gap-2">
                <select aria-label={`How binding rule ${i + 1} is`} className="field w-[104px] shrink-0" value={r.strength} onChange={(e) => set(i, { strength: e.target.value as RuleStrength })}>
                  {RULE_STRENGTHS.map((s) => (
                    <option key={s} value={s}>{STRENGTH_LABELS[s]}</option>
                  ))}
                </select>
                <input id={`${id}-rule-${i}`} aria-label={`Rule ${i + 1}`} className="field min-w-0 flex-1" maxLength={RULE_LIMITS.text} autoComplete="off" placeholder={EXAMPLES[i % EXAMPLES.length]} value={r.text} onChange={(e) => set(i, { text: e.target.value })} />
                <button type="button" className="btn btn-ghost btn-sm shrink-0" aria-label={`Remove rule ${i + 1}`} onClick={() => onChange(rules.filter((_, j) => j !== i))}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-graphite">
                <select aria-label={`What rule ${i + 1} counts`} className="field w-auto max-w-full text-[13px]" value={r.what} onChange={(e) => set(i, { what: e.target.value as RuleMeasure | "", ...(e.target.value === "" ? { min: "", max: "" } : {}) })}>
                  <option value="">Judged, not counted</option>
                  {RULE_MEASURES.map((m) => (
                    <option key={m} value={m}>{MEASURE_LABELS[m]}</option>
                  ))}
                </select>
                {r.what !== "" && (
                  <>
                    <label className="flex items-center gap-1.5">
                      at least
                      <input aria-label={`The least of rule ${i + 1}, percent`} className="field num w-[60px]" inputMode="numeric" maxLength={3} autoComplete="off" value={r.min} onChange={(e) => set(i, { min: e.target.value })} />%
                    </label>
                    <label className="flex items-center gap-1.5">
                      at most
                      <input aria-label={`The most of rule ${i + 1}, percent`} className="field num w-[60px]" inputMode="numeric" maxLength={3} autoComplete="off" value={r.max} onChange={(e) => set(i, { max: e.target.value })} />%
                    </label>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {rules.length < RULE_LIMITS.rules && (
        <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={add}>
          <Plus className="size-3.5" aria-hidden />
          Add a rule
        </button>
      )}
    </div>
  );
}
