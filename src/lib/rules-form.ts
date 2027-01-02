/** A creator's rules as typed (#622), for a brand and for one video, and the rules they make, checked as the server checks them. */
import { rulesProblem } from "@/lib/video/director/rules";
import { RULE_MEASURES, RULE_STRENGTHS, type DirectionRule, type RuleMeasure, type RuleStrength } from "@/types/playbook";

export interface RuleForm {
  id: string;
  text: string;
  strength: RuleStrength;
  /** What of the video is counted; empty for a rule that is judged. */
  what: RuleMeasure | "";
  min: string;
  max: string;
}

/** Whether something kept in the browser is a rule as typed. */
export function isRuleForm(value: unknown): value is RuleForm {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const typed = [v.id, v.text, v.min, v.max].every((x) => typeof x === "string");
  return typed && (RULE_STRENGTHS as readonly unknown[]).includes(v.strength) && (v.what === "" || (RULE_MEASURES as readonly unknown[]).includes(v.what));
}

export const rulesFormOf = (rules: readonly DirectionRule[] | undefined): RuleForm[] =>
  (rules ?? []).map((r) => ({ id: r.id, text: r.text, strength: r.strength, what: r.measure?.what ?? "", min: r.measure?.min === undefined ? "" : String(r.measure.min), max: r.measure?.max === undefined ? "" : String(r.measure.max) }));

/** A new rule with an id none of the others has. */
export function newRule(rules: readonly RuleForm[]): RuleForm {
  let n = rules.length + 1;
  while (rules.some((r) => r.id === `rule-${n}`)) n++;
  return { id: `rule-${n}`, text: "", strength: "prefer", what: "", min: "", max: "" };
}

const percent = (typed: string): number | undefined => (typed.trim() === "" ? undefined : /^\d{1,3}$/.test(typed.trim()) ? Number(typed.trim()) : Number.NaN);

/** The rules to store, or why they cannot be. A row nothing was written in is no rule. */
export function rulesFromForm(form: readonly RuleForm[]): { ok: true; rules: DirectionRule[] } | { ok: false; error: string } {
  const rules = form
    .filter((r) => r.text.trim() !== "" || r.what !== "")
    .map((r): DirectionRule => {
      const min = percent(r.min);
      const max = percent(r.max);
      return { id: r.id, text: r.text.trim(), strength: r.strength, ...(r.what === "" ? {} : { measure: { what: r.what, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) } }) };
    });
  const problem = rulesProblem(rules);
  return problem ? { ok: false, error: problem } : { ok: true, rules };
}
