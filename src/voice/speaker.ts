// Voice output — speak text via the macOS `say` command, and expose whether
// Jarvis is currently talking so the listener can mute itself (avoid hearing
// its own voice) and interrupt playback when the user barges in.

let speaking = false;
let current: Bun.Subprocess | null = null;

/** True while a `say` is in progress. */
export function isSpeaking(): boolean {
  return speaking;
}

/** Speak `text` aloud and print it. Resolves when speech finishes (or is stopped). */
export async function speak(text: string): Promise<void> {
  console.log(`🤖 ${text}`);
  speaking = true;
  current = Bun.spawn(["say", text]);
  try {
    await current.exited;
  } finally {
    speaking = false;
    current = null;
  }
}

/** Immediately stop any in-progress speech (used for user barge-in). */
export function stopSpeaking(): void {
  if (current) {
    current.kill();
    current = null;
  }
  speaking = false;
}
