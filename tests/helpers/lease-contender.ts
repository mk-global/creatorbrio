/**
 * One process racing for a production's lease (tests/autopilot-ledger.test.ts).
 * Run with jiti: `lease-contender.ts <storeRoot> <productionId> <instance>`.
 * It loads the ledger and prints `ready`, acquires when a line arrives on
 * standard input, prints `{ "won": boolean }`, and stays alive, holding
 * whatever it won, until standard input closes.
 */
import { createInterface } from "node:readline";

import { Ledger } from "../../src/lib/video/autopilot/ledger";

const [root, productionId, instance] = process.argv.slice(2);
const ledger = new Ledger(root, productionId, instance);
const lines = createInterface({ input: process.stdin });
let started = false;
lines.on("line", () => {
  if (started) return;
  started = true;
  void ledger.acquire().then(
    (won) => process.stdout.write(`${JSON.stringify({ won })}\n`),
    (error: unknown) => process.stdout.write(`${JSON.stringify({ error: String(error) })}\n`)
  );
});
lines.on("close", () => process.exit(0));
process.stdout.write("ready\n");
