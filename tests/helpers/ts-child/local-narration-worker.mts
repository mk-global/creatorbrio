// A real OS process that narrates one section with the local engine (#349),
// for tests/narration-local.test.ts: started with Node's environment proxy
// turned on, it shows where the engine's request really goes. It hears each
// word of the section as written, and prints one JSON line: the take's word
// count, or the failure's code.
//
// Usage: node --import ./register.mjs local-narration-worker.mts <speech server address> <section text>
import { LocalNarrationEngine } from "../../../src/lib/video/narration/local";

const [url, text] = process.argv.slice(2);
const heard = text.split(" ").map((word, i) => ({ text: word, startMs: i * 300, endMs: i * 300 + 280 }));
const engine = new LocalNarrationEngine({ url, transcriber: { readiness: () => ({ ok: true, identity: "stand-in-whisper" }), words: async () => heard } });
const outcome = await engine.narrate({ text, voiceId: "af_heart", direction: { rate: 1 }, usage: "commercial", previousText: null, nextText: null }).then(
  (take) => ({ words: take.words.length }),
  (error: { code?: string }) => ({ code: error.code ?? "thrown" })
);
process.stdout.write(`${JSON.stringify(outcome)}\n`);
