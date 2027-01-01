/**
 * Admission of production documents.
 *
 * `admitProduction()` is the only way an untrusted value (a file read from
 * disk, a request body, an agent's proposal) becomes a `Production`. It is
 * pure: it never writes to its input, touches the file system or calls the
 * network. It either returns a deep copy of the accepted document, or every
 * problem it found with its path and a stable code.
 *
 * Versioning: every change to the persisted shape increments
 * `PRODUCTION_SCHEMA_VERSION` and registers a migration from the previous
 * version. Older documents are migrated step by step, on a copy, and the
 * result is admitted as the current version. Documents newer than this
 * CreatorBrio are refused rather than guessed at, so an older install never
 * silently drops fields it does not understand.
 */

import { PRODUCTION_SCHEMA_VERSION, type Production } from "@/types/production";
import { checkDocument } from "./shape-document";
import { checkInvariants, type InvariantContext } from "./invariants";
import { Issues, isPlainObject, type AdmissionIssue } from "./primitives";

export interface ProductionMigration {
  from: number;
  to: number;
  /** Receives a private copy of the document; returns the document at version `to`. */
  migrate(doc: Record<string, unknown>): unknown;
}

/**
 * Registered migrations, oldest first. Version 1 was the merged research's
 * design sketch (`VideoProject`) and was never persisted, so no stored
 * document can be at version 1. Version 3 (#281) only adds optional fields.
 * Render snapshots are migrated too: the render pipeline admits a render's
 * stored snapshot before compiling it (#374), so a migration that reshapes
 * content reaches renders requested before the upgrade as well.
 */
export const PRODUCTION_MIGRATIONS: readonly ProductionMigration[] = [
  { from: 2, to: 3, migrate: (doc) => ({ ...doc, schemaVersion: 3 }) },
  // Version 4 (#342) only adds optional fields.
  { from: 3, to: 4, migrate: (doc) => ({ ...doc, schemaVersion: 4 }) },
  // Version 5 (#380) only adds a script line's optional authorship stamp; a line from before it has none.
  { from: 4, to: 5, migrate: (doc) => ({ ...doc, schemaVersion: 5 }) },
  // Version 6 (#510) only adds a narration direction's optional tone.
  { from: 5, to: 6, migrate: (doc) => ({ ...doc, schemaVersion: 6 }) },
  // Version 7 (#512) only adds the brief's optional copy of the brand's Video Playbook.
  { from: 6, to: 7, migrate: (doc) => ({ ...doc, schemaVersion: 7 }) },
  // Version 8 (#515) only adds the storyboard's optional story plan.
  { from: 7, to: 8, migrate: (doc) => ({ ...doc, schemaVersion: 8 }) },
  // Version 9 (#513) only adds a still's optional source moment and a scene's optional pictures.
  { from: 8, to: 9, migrate: (doc) => ({ ...doc, schemaVersion: 9 }) },
  // Version 10 (#514) only adds the optional picture shares of the playbook's mix.
  { from: 9, to: 10, migrate: (doc) => ({ ...doc, schemaVersion: 10 }) },
  // Version 11 (#537) only adds a kind of research source, the notes of what is seen in footage.
  { from: 10, to: 11, migrate: (doc) => ({ ...doc, schemaVersion: 11 }) },
  // Version 12 (#554) only adds a video's optional direction and a scene's optional cut.
  { from: 11, to: 12, migrate: (doc) => ({ ...doc, schemaVersion: 12 }) },
  // Version 13 (#556) only adds the narrator's optional level to a scene's cut.
  { from: 12, to: 13, migrate: (doc) => ({ ...doc, schemaVersion: 13 }) },
  // Version 14 (#559) only adds the storyboard's optional music and the playbook's.
  { from: 13, to: 14, migrate: (doc) => ({ ...doc, schemaVersion: 14 }) },
  // Version 15 (#531) only adds the storyboard's optional motion graphics, the optional mark on their clips and the playbook's optional preferences for them.
  { from: 14, to: 15, migrate: (doc) => ({ ...doc, schemaVersion: 15 }) },
  // Version 16 (#587) only adds the direction's optional episode labels.
  { from: 15, to: 16, migrate: (doc) => ({ ...doc, schemaVersion: 16 }) },
  // Version 17 (#615) only adds the timeline's optional transitions and effects and the storyboard's optional wishes for motion graphics.
  { from: 16, to: 17, migrate: (doc) => ({ ...doc, schemaVersion: 17 }) },
];

export interface AdmissionOptions extends InvariantContext {
  /** Overrides the registered migrations; for tests of the migration path. */
  migrations?: readonly ProductionMigration[];
}

export type AdmissionResult =
  | { ok: true; production: Production; migratedFrom: number | null }
  | { ok: false; issues: AdmissionIssue[] };

/** A deep copy of plain JSON data that shares nothing with the original. */
function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function admitProduction(input: unknown, options: AdmissionOptions = {}): AdmissionResult {
  const issues = new Issues();
  if (!isPlainObject(input)) {
    issues.add("", "not_object", "a production document must be a JSON object");
    return { ok: false, issues: issues.list };
  }

  const version = input.schemaVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    issues.add("schemaVersion", "unsupported_schema_version", "expected a positive whole schema version");
    return { ok: false, issues: issues.list };
  }
  if (version > PRODUCTION_SCHEMA_VERSION) {
    issues.add(
      "schemaVersion",
      "schema_version_too_new",
      `this document was written by a newer CreatorBrio (schema ${version}; this version reads up to ${PRODUCTION_SCHEMA_VERSION})`
    );
    return { ok: false, issues: issues.list };
  }

  let doc: Record<string, unknown> = input;
  let migratedFrom: number | null = null;
  if (version < PRODUCTION_SCHEMA_VERSION) {
    const migrated = migrate(input, version, options.migrations ?? PRODUCTION_MIGRATIONS, issues);
    if (!migrated) return { ok: false, issues: issues.list };
    doc = migrated;
    migratedFrom = version;
  }

  checkDocument(issues, doc);
  if (issues.empty) checkInvariants(issues, doc as unknown as Production, options);
  if (!issues.empty) return { ok: false, issues: issues.list };

  return { ok: true, production: copyJson(doc) as unknown as Production, migratedFrom };
}

function migrate(
  input: Record<string, unknown>,
  from: number,
  migrations: readonly ProductionMigration[],
  issues: Issues
): Record<string, unknown> | null {
  let version = from;
  let doc: unknown;
  try {
    doc = copyJson(input);
  } catch {
    issues.add("", "migration_failed", "the document is not plain JSON and cannot be migrated");
    return null;
  }
  while (version < PRODUCTION_SCHEMA_VERSION) {
    const step = migrations.find((m) => m.from === version);
    if (!step || step.to <= version) {
      issues.add("schemaVersion", "unsupported_schema_version", `there is no migration from schema version ${version}`);
      return null;
    }
    try {
      doc = step.migrate(doc as Record<string, unknown>);
    } catch {
      issues.add("schemaVersion", "migration_failed", `the migration from schema version ${version} failed`);
      return null;
    }
    if (!isPlainObject(doc) || doc.schemaVersion !== step.to) {
      issues.add("schemaVersion", "migration_failed", `the migration from schema version ${version} did not produce version ${step.to}`);
      return null;
    }
    version = step.to;
  }
  return doc as Record<string, unknown>;
}
