// Jarvis — entry point.
//
// Wires the pieces together:
//   listener (mic → STT) → agent (LLM + tools) → speaker (TTS)
//
// Run:  bun run src/index.ts   (or `bun start`).  Ctrl-C to stop.

import { startListening } from "./voice/listener";
import { speak, isSpeaking, stopSpeaking } from "./voice/speaker";
import { runAgent } from "./agent";

console.log("🎙️  Jarvis is listening (Ctrl-C to stop)…\n");

await startListening({
  isMuted: isSpeaking,
  onInterrupt: stopSpeaking, // user talked over Jarvis → cut the audio
  onUtterance: async (text) => {
    console.log(`🗣️  ${text}`);
    try {
      const reply = await runAgent(text);
      if (reply) await speak(reply);
    } catch (err) {
      console.error("⚠️  agent error:", err);
    }
  },
});
