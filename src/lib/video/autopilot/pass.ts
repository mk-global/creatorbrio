/**
 * One reconcile pass (#283, under #278): decide, for every step of the
 * walking skeleton, whether its recorded evidence still holds, run only the
 * steps whose inputs changed or whose output is missing, and commit what they
 * produce in one short service run per phase.
 *
 * Rules (docs/architecture/video-autopilot.md):
 * - A step is reused only when a succeeded record has the same fingerprint and
 *   the output it recorded is still what the production holds.
 * - Output present with no matching record (a person's work, an edit, or a
 *   lost ledger) is verified, recorded and never regenerated.
 * - A hand-edited (diverged) realization is never re-realized; when its
 *   inputs changed since, that is a material finding naming the scene.
 * - Model calls and renders happen outside any run, so a person's edits are
 *   refused only while a short commit section holds the production.
 * - Nothing commits after a person's undo, redo, label restore or recovery
 *   until they continue (a forward edit, or Continue).
 *
 * This first part (#297) recovers what a stopped server left and checks
 * the history; the steps arrive in the parts that follow, the rules document
 * with the controller, and nothing in the app starts a pass yet.
 */
import type { RenderEvidence } from "./checks";
import { digest, productionSlice } from "./fingerprint";
import type { Ledger } from "./ledger";
import type { ModelRuntime } from "./runtime";
import { ProductionService } from "./service";
import type { Finding, ReconcileReport, ReportStep, RunRecord } from "./types";
import type { LoadedProduction } from "@/lib/video/production/store/store";

export interface PassDeps {
  service: ProductionService;
  ledger: Ledger;
  runtime: ModelRuntime;
  brand: { name: string; colors: { primary?: string; secondary?: string } | null };
  signal: AbortSignal;
  now: () => string;
  log: (event: string, fields: Record<string, unknown>) => void;
  /** How often a render job is read while waiting for it. */
  pollMs?: number;
  /** Probes the rendered file; the FFmpeg-based check unless a test replaces it. */
  checkRender?: (evidence: RenderEvidence) => Promise<Finding[]>;
}

class Stop extends Error {
  constructor(
    readonly state: RunRecord["state"],
    readonly reason: string | null
  ) {
    super(reason ?? state);
  }
}

class Retry extends Error {}

export class Pass {
  private readonly steps: ReportStep[] = [];
  private readonly findings: Finding[] = [];
  private committed = 0;
  private cost = 0;
  private readonly startedAt: string;
  private state!: LoadedProduction;

  constructor(
    private readonly deps: PassDeps,
    private run: RunRecord,
    private readonly productionId: string,
    private readonly trigger: string
  ) {
    this.startedAt = deps.now();
  }

  /** Runs the pass to its end and returns its report; the run record is saved throughout. */
  async execute(): Promise<{ report: ReconcileReport; run: RunRecord; retry: boolean }> {
    let retry = false;
    try {
      await this.recover();
      await this.reload();
      await this.setState("idle", null);
    } catch (error) {
      if (error instanceof Stop) await this.setState(error.state, error.reason);
      else if (error instanceof Retry) retry = true;
      else {
        this.deps.log("pass_failed", { productionId: this.productionId, name: (error as Error)?.name });
        await this.setState("failed", "an unexpected error stopped this run; Resume tries again");
      }
    }
    if (this.deps.signal.aborted && this.run.state !== "stopped") await this.setState("stopped", null);
    this.run.passes += 1;
    await this.save();
    const report: ReconcileReport = {
      pass: this.run.passes,
      startedAt: this.startedAt,
      endedAt: this.deps.now(),
      trigger: this.trigger,
      steps: this.steps,
      findings: this.findings,
      state: this.run.state,
      committedChangeSets: this.committed,
      costUsd: Number(this.cost.toFixed(6)),
    };
    await this.deps.ledger.writeReport(report);
    return { report, run: this.run, retry };
  }

  // -- housekeeping -------------------------------------------------------------

  /** Saves the run; the person may raise the cap during a pass, so the cap on disk wins. */
  private async save(): Promise<void> {
    await this.deps.ledger.updateRun((onDisk) => {
      if (onDisk) this.run.budget.capUsd = onDisk.budget.capUsd;
      // A Continue pressed during this pass: adopt it rather than write over it.
      if (onDisk && onDisk.continuedAtGeneration > this.run.continuedAtGeneration) {
        this.run.continuedAtGeneration = onDisk.continuedAtGeneration;
        // A hold this pass found for a command after that Continue still stands.
        if (this.run.historyHold && this.run.historyHold.generation <= onDisk.continuedAtGeneration) this.run.historyHold = null;
      }
      this.run.updatedAt = this.deps.now();
      return this.run;
    });
  }

  private async setState(state: RunRecord["state"], reason: string | null): Promise<void> {
    this.run.state = state;
    this.run.reason = reason;
    await this.save();
  }

  private async reload(): Promise<void> {
    const loaded = await this.deps.service.load(this.productionId);
    if (loaded.status !== "ok") throw new Stop("failed", `the production cannot be read (${loaded.status})`);
    this.state = loaded.state;
    // A person may undo, redo or restore at any moment of a pass: every
    // reload looks, so the pass never builds on a state it should pause for.
    await this.checkHistory();
  }

  /**
   * After a restart: charges unknown model outcomes their whole reservation,
   * keeps a service run a stopped process left open, and settles step records
   * that were committing against the change sets the store actually holds.
   * A service run this process left open is stale (one pass runs per
   * production at a time), for example when keeping it after a commit failed;
   * it is kept too, so later commits are not refused until a restart.
   */
  private async recover(): Promise<void> {
    for (const attempt of await this.deps.ledger.listAttempts()) {
      if (attempt.status !== "reserved") continue;
      // Charge first, then mark: a crash between the two counts the call twice, never not at all.
      this.run.budget.uncertainUsd += attempt.capUsd;
      await this.save();
      await this.deps.ledger.writeAttempt({ ...attempt, status: "uncertain", endedAt: this.deps.now() });
    }
    await this.reload();
    const open = this.state.run;
    if (open && ProductionService.isServiceRun(open.runId)) {
      const kept = open.ownedHere ? await this.deps.service.keepRun(this.productionId, open.runId) : await this.deps.service.keepInterruptedRun(this.productionId, open.runId);
      if (kept.status === "owner_alive") throw new Stop("failed", "another CreatorBrio process may still be running this production; Resume tries again once it has stopped");
      if (kept.status !== "applied") throw new Stop("failed", "the interrupted automatic changes could not be kept");
      await this.reload();
    }
    this.run.openRunId = null;
    const known = new Set(this.state.history.undo.flatMap((s) => s.changeSetIds));
    for (const record of await this.deps.ledger.listSteps()) {
      if (record.status !== "committing") continue;
      if (record.changeSetId && known.has(record.changeSetId)) await this.deps.ledger.writeStep({ ...record, status: "succeeded" });
      else if (!record.proposal) await this.deps.ledger.writeStep({ ...record, status: "failed", failure: "not committed before the server stopped" });
    }
    await this.save();
  }

  /**
   * Pauses after a person's undo, redo, label restore or recovery since they
   * last pressed Continue, until someone changes the production from what that
   * command left. The first pass that sees such a command records it and the
   * content it left (stamp-free) in the run record as the hold, so the journal
   * the store prunes no longer matters; naming a version, an agent run that
   * changed nothing or was discarded, or any route back to the same content
   * keeps the pause. While an agent run is open nothing releases the hold, so
   * a later discard cannot slip past it. A history that cannot be read pauses,
   * and so does a journal gap the pass cannot see past with nothing changed.
   */
  private async checkHistory(): Promise<void> {
    const s = this.state;
    const pause = (why = "you undid, redid or restored a version; edit or press Continue to let automatic production go on") => new Stop("paused_for_history", why);
    const content = digest(productionSlice(s.history.current));
    const from = Math.max(this.run.continuedAtGeneration, this.run.historyCheckedThrough ?? 0);
    if (s.generation > from) {
      const history = await this.deps.service.historySince(this.productionId, from);
      if (history.status !== "ok") throw pause("the production's history could not be read, so automatic production paused; press Continue to go on");
      if (history.latest) {
        this.run.historyHold = { generation: history.latest.generation, content: digest(productionSlice(history.latest.left)) };
      } else if (!history.complete && (digest(productionSlice(history.oldest)) === content || s.history.redo.length > 0)) {
        // A pending redo across a journal gap is an undo the pass never saw.
        throw pause("automatic production could not tell from the history it keeps whether you undid or restored a version; press Continue to go on");
      }
      this.run.historyCheckedThrough = s.generation;
    }
    if (s.run && !ProductionService.isServiceRun(s.run.runId)) throw new Stop("waiting", "an agent run is open; automatic production waits until it ends");
    const hold = this.run.historyHold;
    if (hold) {
      if (hold.content === content) throw pause();
      // Someone changed the production since: a forward change releases the hold.
      this.run.historyHold = null;
    }
  }
}
