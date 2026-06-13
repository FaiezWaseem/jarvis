// Voice input — real-time mic capture → local Whisper (offline STT).
//
// Pipeline:
//   ffmpeg (mic, 16kHz mono PCM) ─▶ energy VAD ─▶ buffer utterance
//   ─▶ on trailing silence ─▶ whisper.cpp (local, Metal) ─▶ transcript
//
// `startListening` runs forever, calling `onUtterance(text)` for each detected
// phrase. While `isMuted()` returns true (e.g. Jarvis is speaking), incoming
// audio is discarded so it never transcribes its own voice.

import { resolve } from "node:path";

// whisper.cpp lives in node_modules, two levels up from src/voice/.
const PROJECT_ROOT = resolve(import.meta.dir, "../..");
const WHISPER_DIR = resolve(
  PROJECT_ROOT,
  "node_modules/nodejs-whisper/cpp/whisper.cpp",
);
const WHISPER_BIN = `${WHISPER_DIR}/build/bin/whisper-cli`;
const MODEL = `${WHISPER_DIR}/models/ggml-base.en.bin`;

const SAMPLE_RATE = 16000; // Hz — what whisper.cpp expects
const FRAME_BYTES = 2; // s16le = 2 bytes/sample, mono
const AUDIO_DEVICE = ":0"; // avfoundation audio input index (see device list)

const SILENCE_THRESHOLD = 500; // RMS amplitude gate; raise if it false-triggers
const SILENCE_MS = 800; // trailing silence that ends an utterance
const MIN_SPEECH_MS = 400; // ignore blips shorter than this
const MAX_UTTERANCE_MS = 30_000; // hard cap so a long monologue still flushes

// Barge-in: detect the user starting to talk *while Jarvis is speaking*, so we
// can cut playback short. The mic also hears Jarvis's own voice (echo), so this
// uses a higher gate and requires sustained speech to avoid self-triggering.
// For reliable barge-in, use headphones (no echo) or raise BARGE_IN_THRESHOLD.
const BARGE_IN_THRESHOLD = 1600; // RMS gate during playback (> SILENCE_THRESHOLD)
const BARGE_IN_MS = 350; // sustained loud audio required to count as an interruption

export interface ListenerOptions {
  /** Called with the transcript of each detected utterance. */
  onUtterance: (text: string) => void | Promise<void>;
  /** When this returns true, mic input is ignored (e.g. while speaking). */
  isMuted?: () => boolean;
  /** Called when the user starts talking over Jarvis — stop playback here. */
  onInterrupt?: () => void;
}

function rms(buf: Buffer): number {
  const n = buf.length / FRAME_BYTES;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i + 1 < buf.length; i += FRAME_BYTES) {
    const s = buf.readInt16LE(i);
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

const bytesToMs = (bytes: number) => (bytes / FRAME_BYTES / SAMPLE_RATE) * 1000;

function pcmToWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * FRAME_BYTES, 28);
  header.writeUInt16LE(FRAME_BYTES, 32);
  header.writeUInt16LE(16, 34); // bits/sample
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Start capturing the mic and emitting transcripts. Never resolves. */
export async function startListening(opts: ListenerOptions): Promise<void> {
  const { onUtterance, isMuted, onInterrupt } = opts;

  const ffmpeg = Bun.spawn(
    [
      "ffmpeg",
      "-hide_banner",
      "-loglevel", "error",
      "-f", "avfoundation",
      "-i", AUDIO_DEVICE,
      "-ar", String(SAMPLE_RATE),
      "-ac", "1",
      "-f", "s16le",
      "pipe:1",
    ],
    { stdout: "pipe", stderr: "inherit" },
  );

  process.on("SIGINT", () => {
    ffmpeg.kill();
    process.exit(0);
  });

  // ── Utterance state ──
  let speech: Buffer[] = [];
  let speaking = false;
  let silenceMs = 0;
  let busy = false;

  // ── Barge-in state (only used while muted/speaking) ──
  let bargeBuf: Buffer[] = [];
  let bargeMs = 0;

  const utteranceMs = () =>
    bytesToMs(speech.reduce((a, b) => a + b.length, 0));

  async function transcribe(pcm: Buffer) {
    // Drop overlapping utterances rather than queueing — keeps it real-time.
    if (busy) return;
    busy = true;
    const wavPath = "/tmp/jarvis-utterance.wav";
    try {
      await Bun.write(wavPath, pcmToWav(pcm));
      const proc = Bun.spawn(
        [WHISPER_BIN, "-m", MODEL, "-f", wavPath, "-nt", "-np", "-t", "4"],
        { stdout: "pipe", stderr: "ignore" },
      );
      const text = (await new Response(proc.stdout).text()).trim();
      if (text) await onUtterance(text);
    } catch (err) {
      console.error("⚠️  transcription failed:", err);
    } finally {
      busy = false;
    }
  }

  function flush() {
    if (utteranceMs() - silenceMs >= MIN_SPEECH_MS) {
      transcribe(Buffer.concat(speech));
    }
    speech = [];
    speaking = false;
    silenceMs = 0;
  }

  // `as any`: Bun's stdout is async-iterable at runtime; the DOM lib's
  // ReadableStream type (pulled in for Playwright) doesn't model that.
  for await (const chunk of ffmpeg.stdout as any) {
    const buf = Buffer.from(chunk);

    // While Jarvis is speaking, don't capture normally (we'd hear ourselves).
    // Instead, watch for the user barging in: sustained loud audio above a
    // higher gate. When detected, stop playback and start capturing — seeding
    // the new utterance with the audio heard during detection.
    if (isMuted?.()) {
      if (rms(buf) > BARGE_IN_THRESHOLD) {
        bargeBuf.push(buf);
        bargeMs += bytesToMs(buf.length);
      } else {
        bargeBuf = [];
        bargeMs = 0;
      }

      if (bargeMs >= BARGE_IN_MS) {
        console.log("✋ interrupted");
        onInterrupt?.(); // stop the audio; isMuted() becomes false
        speech = bargeBuf; // keep the start of what the user said
        speaking = true;
        silenceMs = 0;
        bargeBuf = [];
        bargeMs = 0;
      }
      continue;
    }

    // Not speaking — clear any leftover barge-in state.
    if (bargeMs || bargeBuf.length) {
      bargeBuf = [];
      bargeMs = 0;
    }

    const loud = rms(buf) > SILENCE_THRESHOLD;

    if (loud) {
      speaking = true;
      silenceMs = 0;
      speech.push(buf);
    } else if (speaking) {
      speech.push(buf);
      silenceMs += bytesToMs(buf.length);
      if (silenceMs >= SILENCE_MS) flush();
    }

    if (speaking && utteranceMs() >= MAX_UTTERANCE_MS) flush();
  }
}
