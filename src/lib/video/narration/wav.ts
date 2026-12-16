/**
 * 16-bit PCM WAV, the one audio form a narration take is kept in (#347): read
 * strictly, so a provider answering in another form is refused instead of
 * guessed at, and written for the deterministic stand-in engine.
 */
import { NarrationError } from "./types";

export interface WavFacts {
  sampleRate: number;
  channels: number;
  durationMs: number;
  dataOffset: number;
  dataBytes: number;
}

const bad = () => new NarrationError("permanent", "unexpected_audio", "the narration audio is not 16-bit PCM WAV");
const truncated = () => new NarrationError("permanent", "audio_truncated", "the narration audio ends before the length it declares");

export function readWav(buf: Buffer): WavFacts {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw bad();
  let at = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString("ascii", at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > buf.length) throw bad();
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels < 1 || fmt.channels > 2 || fmt.sampleRate < 8000 || fmt.sampleRate > 48000) throw bad();
      // Streamed WAV may declare an unknown length (0 or 0xFFFFFFFF): the data runs to the end of the buffer.
      // Any other declared length must fit, or the audio was cut short and its duration would be a guess.
      const streaming = size === 0 || size === 0xffffffff;
      if (!streaming && body + size > buf.length) throw truncated();
      const dataBytes = streaming ? buf.length - body : size;
      const frame = 2 * fmt.channels;
      if (dataBytes <= 0 || dataBytes % frame !== 0) throw bad();
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, durationMs: Math.round((dataBytes / frame / fmt.sampleRate) * 1000), dataOffset: body, dataBytes };
    }
    at = body + size + (size % 2);
  }
  throw bad();
}

/** A plain 16-bit PCM WAV file's 44-byte header and room for `data` bytes after it. */
function wavFile(data: number, sampleRate: number, channels: number): Buffer {
  const buf = Buffer.alloc(44 + data);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + data, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(data, 40);
  return buf;
}

/** Mono 16-bit PCM samples as a WAV file. */
export function writeWav(samples: Int16Array, sampleRate: number): Buffer {
  const buf = wavFile(samples.length * 2, sampleRate, 1);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

/**
 * The same audio as a plain WAV file (#349): one format chunk and one data
 * chunk of exactly its length, so a streamed answer's unknown lengths and
 * any metadata chunk a server adds are not kept with a take.
 */
export function canonicalWav(buf: Buffer, facts: WavFacts = readWav(buf)): Buffer {
  const out = wavFile(facts.dataBytes, facts.sampleRate, facts.channels);
  buf.copy(out, 44, facts.dataOffset, facts.dataOffset + facts.dataBytes);
  return out;
}
