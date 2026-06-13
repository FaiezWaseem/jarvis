// One-time native setup for the local speech-to-text stack.
//
//   bun run src/scripts/setup.ts [model]   (default model: base.en)
//
// Idempotent: downloads the Whisper model and builds whisper.cpp only if they
// aren't already present.

import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { $ } from "bun";

const PROJECT_ROOT = resolve(import.meta.dir, "../..");
const WHISPER_DIR = resolve(
  PROJECT_ROOT,
  "node_modules/nodejs-whisper/cpp/whisper.cpp",
);

const model = process.argv[2] ?? "base.en";
const modelPath = `${WHISPER_DIR}/models/ggml-${model}.bin`;
const binPath = `${WHISPER_DIR}/build/bin/whisper-cli`;

if (!existsSync(WHISPER_DIR)) {
  console.error("✗ nodejs-whisper not installed. Run `bun install` first.");
  process.exit(1);
}

// 1. Model
if (existsSync(modelPath)) {
  console.log(`✓ Model already present: ggml-${model}.bin`);
} else {
  console.log(`↓ Downloading Whisper model '${model}'…`);
  await $`bash ./models/download-ggml-model.sh ${model}`.cwd(WHISPER_DIR);
  console.log("✓ Model downloaded.");
}

// 2. Build whisper.cpp (needs cmake — `brew install cmake`)
if (existsSync(binPath)) {
  console.log("✓ whisper-cli already built.");
} else {
  console.log("⚙ Building whisper.cpp (this can take a minute)…");
  await $`cmake -B build -DCMAKE_BUILD_TYPE=Release`.cwd(WHISPER_DIR);
  await $`cmake --build build --config Release -j`.cwd(WHISPER_DIR);
  console.log("✓ whisper-cli built.");
}

console.log("\n🎉 Setup complete. Configure .env, then run `bun start`.");
