# Jarvis

A voice assistant for macOS, built on [Bun](https://bun.com). It listens to
your microphone, transcribes speech **locally** (offline), sends the text to an
LLM that can **call tools and control the computer** (keyboard, mouse, screen,
and a web browser), and **speaks the reply back**.

```
🎙️ mic ─▶ ffmpeg ─▶ energy VAD ─▶ whisper.cpp ─▶ OpenAI-compatible LLM ─▶ say 🔊
          (capture)   (segment)    (local STT)     (brain + tools)        (TTS)
                                                          │
                                            use_computer  ▼  (vision loop)
                                       screenshot → pick action → click/type/browse → repeat
```

Speech-to-text runs entirely on-device. Only the transcript text (and, for
computer-use tasks, screenshots) leave your machine, and only to the endpoint
you configure.

---

## Quick start

```bash
# 1. Install JS deps
bun install

# 2. One-time native setup (downloads the Whisper model + builds whisper.cpp)
bun run setup

# 3. Configure the LLM endpoint
cp .env.example .env        # then edit .env with your key / base URL / model

# 4. Run
bun start
```

Say *"What time is it?"* or *"Open Safari"*. You'll see:

- `🗣️ …` — what you said (transcript)
- `🤖 …` — Jarvis's reply (also spoken aloud)

Press `Ctrl-C` to stop.

---

## Prerequisites

| Tool | Why | Install |
|------|-----|---------|
| [Bun](https://bun.com) | Runtime | `curl -fsSL https://bun.sh/install \| bash` |
| `ffmpeg` | Mic capture | `brew install ffmpeg` |
| `cmake` | Builds whisper.cpp | `brew install cmake` |
| `say` | Text-to-speech | Built into macOS |
| `cliclick` | Keyboard/mouse control | `brew install cliclick` |
| `screencapture` | Screen view | Built into macOS |
| `playwright` (chromium) | Browser control | `bun add playwright && bunx playwright install chromium` |

This project targets **macOS** — mic capture uses ffmpeg's `avfoundation`
backend, TTS uses `say`, screenshots use `screencapture`, and input control
uses `cliclick`.

---

## First-time setup (native STT)

Speech-to-text is powered by [`nodejs-whisper`](https://www.npmjs.com/package/nodejs-whisper),
which bundles [whisper.cpp](https://github.com/ggerganov/whisper.cpp). The
`bun run setup` script ([src/scripts/setup.ts](src/scripts/setup.ts)) does both
steps below for you, idempotently:

```bash
bun run setup            # default model: base.en
bun run setup small.en   # or pick another model
```

It is equivalent to running, by hand:

**1. Download a model** (`base.en` is a good speed/accuracy balance):

```bash
cd node_modules/nodejs-whisper/cpp/whisper.cpp
bash ./models/download-ggml-model.sh base.en
```

**2. Build the whisper.cpp binary** (compiles with Metal acceleration on Apple Silicon):

```bash
# still inside node_modules/nodejs-whisper/cpp/whisper.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release -j
```

This produces `build/bin/whisper-cli`, which the listener invokes per utterance.

Verify it works:

```bash
ffmpeg -y -i samples/jfk.mp3 -ar 16000 -ac 1 -c:a pcm_s16le /tmp/jfk.wav
./build/bin/whisper-cli -m models/ggml-base.en.bin -f /tmp/jfk.wav -nt
# → "And so my fellow Americans, ask not what your country can do for you..."
```

> **Mic permission:** the first run will trigger a macOS microphone permission
> prompt for your terminal. Grant it, or Jarvis only hears silence.

---

## Configuration

All LLM config lives in `.env` (gitignored; copy from `.env.example`). Bun loads
it automatically — no `dotenv` needed.

| Variable | Description | Example |
|----------|-------------|---------|
| `OPENAI_API_KEY` | API key for the endpoint | `sk-...` |
| `OPENAI_BASE_URL` | Any OpenAI-compatible endpoint | `https://api.openai.com/v1` |
| `OPENAI_MODEL` | Model id | `gpt-4o-mini` |

Because it speaks the standard chat-completions API, you can point
`OPENAI_BASE_URL` at OpenAI, OpenRouter, Groq, Together, or a **local**
llama.cpp / Ollama server — making the whole assistant fully offline if you want.

---

## How it works

`src/index.ts` is a thin orchestrator that wires three layers together:
**listener** (mic → text) → **agent** (LLM + tools) → **speaker** (text → voice).

### `src/voice/listener.ts` — the ears

The capture + voice-activity loop, exposed as `startListening({ onUtterance, isMuted })`:

1. **Capture** — spawns `ffmpeg` reading the default mic (`avfoundation` device
   `:0`) and emitting raw 16 kHz mono `s16le` PCM to stdout.
2. **Voice activity detection** — for each PCM chunk it computes RMS amplitude.
   Above `SILENCE_THRESHOLD` = speech; the chunk is buffered. Once speech is
   followed by `SILENCE_MS` of quiet, the buffered utterance is flushed.
3. **Transcribe** — the utterance is wrapped in a WAV header and passed to
   `whisper-cli`. The resulting text goes to `onUtterance`. A `busy` flag drops
   overlapping utterances so it stays real-time.
4. **Echo suppression & barge-in** — while `isMuted()` is true (Jarvis is
   speaking, tracked by [src/voice/speaker.ts](src/voice/speaker.ts)), normal
   capture is paused so it doesn't transcribe its own voice. During playback it
   instead watches for the user **barging in**: sustained audio above
   `BARGE_IN_THRESHOLD` for `BARGE_IN_MS` triggers `onInterrupt()`, which calls
   `stopSpeaking()` to cut the audio, then captures the interrupting utterance
   (seeded with the audio already heard).

Tuning knobs (top of `listener.ts`):

| Constant | Default | Effect |
|----------|---------|--------|
| `SILENCE_THRESHOLD` | `500` | RMS gate. Raise if noise false-triggers; lower if soft speech is missed. |
| `SILENCE_MS` | `800` | Trailing quiet that ends an utterance. |
| `MIN_SPEECH_MS` | `400` | Utterances shorter than this are ignored. |
| `MAX_UTTERANCE_MS` | `30000` | Hard cap so a long monologue still flushes. |
| `AUDIO_DEVICE` | `:0` | avfoundation audio input index (see device list below). |
| `MODEL` | `base.en` | Whisper model. Swap to `small.en` for accuracy over speed. |
| `BARGE_IN_THRESHOLD` | `1600` | RMS gate for detecting the user talking *over* playback. Raise if Jarvis interrupts itself (echo); lower if barge-in is unresponsive. |
| `BARGE_IN_MS` | `350` | Sustained loud audio required to count as a barge-in. |

List available input devices:

```bash
ffmpeg -f avfoundation -list_devices true -i ""
```

### `src/agent.ts` — the brain

A thin tool-calling agent over the OpenAI SDK (client shared from
[src/config/llm.ts](src/config/llm.ts)):

- Holds a `history` array (system prompt + turns) so context persists across
  the conversation.
- `runAgent(text)` runs a loop: call the model → if it requests tool calls,
  execute them and feed results back → repeat until it returns a plain text
  reply (max 6 steps as a safety bound).
- The system prompt constrains replies to short, spoken-friendly sentences (no
  markdown/emoji) since they're read aloud.

**Built-in tools:**

| Tool | Action |
|------|--------|
| `get_current_time` | Returns local date/time. |
| `open_app` | `open -a <name>` — launches a macOS app. |
| `open_url` | `open <url>` — opens an https URL in the default browser. |
| `run_bash` | Runs a shell command and returns its output (see **Shell access**). |
| `use_computer` | Hands a task to the **computer-use engine** (see below). |

### Adding a tool

Two edits in [src/agent.ts](src/agent.ts):

1. Add a JSON-schema entry to the `tools` array (name, description, parameters).
2. Add a matching async function to `executors` keyed by the same name. It
   receives the parsed arguments and returns a string the model sees as the
   tool result.

```ts
// 1. schema
{
  type: "function",
  function: {
    name: "get_weather",
    description: "Get current weather for a city.",
    parameters: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
}

// 2. executor
async get_weather({ city }: { city: string }) {
  const r = await fetch(`https://wttr.in/${encodeURIComponent(city)}?format=3`);
  return await r.text();
}
```

The agent loop handles invocation, results, and follow-up automatically.

---

## Shell access (`run_bash`)

The `run_bash` tool lets the agent run arbitrary terminal commands and read
their output — so it can do far more than the built-in tools: file operations,
`git`, network checks, system info, launching CLI tools, package installs, and
so on. It's implemented in [src/utils/shell.ts](src/utils/shell.ts).

This is powerful and runs **autonomously from voice**, so it has guardrails:

- **Command logging** — every command is printed (`$ …`) before it runs.
- **Timeout** — commands are killed after `BASH_TIMEOUT_MS` (default 60s).
- **Output truncation** — output is capped (~6000 chars) so it can't blow up context.
- **Destructive-command refusal** — a few catastrophic patterns (`rm -rf /`,
  `mkfs`, `dd of=/dev/…`, fork bombs, `shutdown`, disk erases) are refused by
  default. Override with `JARVIS_ALLOW_DANGEROUS=1` if you really mean it.

| Env var | Default | Effect |
|---------|---------|--------|
| `BASH_TIMEOUT_MS` | `60000` | Per-command timeout in ms. |
| `JARVIS_ALLOW_DANGEROUS` | unset | Set to `1` to disable the destructive-command refusal. |

> ⚠️ The refusal list is a seatbelt, not a sandbox. The agent can still run
> commands that modify files, install software, or hit the network. Run Jarvis
> on a machine/account where that level of autonomy is acceptable.

---

## Computer control (keyboard, mouse, screen, browser)

When a request needs to actually *operate* the machine, the brain calls the
`use_computer(task)` tool. That hands off to a dedicated **vision computer-use
loop** that runs autonomously until the task is done, then returns a summary the
voice agent speaks back.

```
src/agent.ts ──use_computer(task)──▶ src/computer/index.ts (vision loop)
                                       ├── computer/desktop.ts  screencapture + cliclick
                                       └── computer/browser.ts  Playwright (DOM, Set-of-Marks)
```

### The loop (`src/computer/index.ts`)

Each turn: **observe → act → observe**.

1. **Observe** — capture the current state as an image: a desktop screenshot, or
   (in browser mode) the page with every interactive element outlined and
   **numbered**.
2. **Act** — the image is sent to the vision model with the action tools; it
   calls exactly one (`tool_choice: "required"`).
3. **Execute** — the action runs via `computer/desktop.ts` or
   `computer/browser.ts`; the result plus a fresh screenshot feed the next turn.
4. Stops when the model calls `done` (returns its summary) or after `MAX_STEPS`
   (20). Every action is printed to the console (`🖱 / ⌨️ / 🌐`) and shown on the
   spinner.

**Actions:** `click(x,y)`, `double_click`, `right_click`, `type_text`,
`press_key`, `scroll`, `open_browser`, `browser_goto`, `browser_click(mark)`,
`browser_fill(mark,text)`, `browser_key`, `switch_to_desktop`, `done`.

### Desktop vs. browser

- **Desktop** (`computer/desktop.ts`) — `screencapture` for the screen,
  `cliclick` for mouse/keyboard. The model clicks **pixel coordinates**.
  Screenshots are downscaled to logical-point space so the coordinates the model
  reads map **1:1** to clicks (handles the 2× Retina factor; override with
  `DISPLAY_SCALE` if your display differs). Main display only.
- **Browser** (`computer/browser.ts`) — Playwright with **Set-of-Marks**:
  interactive elements are tagged with numbers, and the model picks a *number*
  instead of guessing a pixel. This is far more reliable, so **web tasks are
  DOM-driven**, not pixel-clicked.

### Required macOS permissions

Grant these to your **terminal app** in System Settings → Privacy & Security,
then restart the terminal:

| Permission | Needed for | Symptom if missing |
|------------|-----------|--------------------|
| **Screen Recording** | `screencapture` | Black/empty screenshots |
| **Accessibility** | `cliclick` mouse/keyboard | Clicks & keystrokes silently do nothing |

`cliclick` prints an *"Accessibility privileges not enabled"* warning until this
is granted.

### Why grounding matters

General vision models are good at *describing* a screen but imprecise at exact
pixel coordinates compared to purpose-built computer-use models. The browser path
sidesteps this entirely (it acts on the DOM); the desktop path is best-effort —
expect occasional misclicks and let the loop self-correct on the next screenshot.

### Safety

Actions run **without per-action confirmation** (voice-driven autonomy is the
goal), bounded by `MAX_STEPS`, full console logging of every action, and
`Ctrl-C` to abort. Treat it like letting an assistant drive your machine — run it
on tasks and accounts where that's acceptable.

---

## Project layout

```
.
├── src/
│   ├── index.ts            # entry point: listener → agent → speaker
│   ├── agent.ts            # voice brain: OpenAI-compatible agent + tools
│   ├── config/
│   │   └── llm.ts          # shared OpenAI client (from .env)
│   ├── voice/
│   │   ├── listener.ts     # ffmpeg mic capture + VAD + whisper STT
│   │   └── speaker.ts      # macOS `say` TTS + speaking state
│   ├── computer/
│   │   ├── index.ts        # computer-use vision loop (observe → act)
│   │   ├── desktop.ts      # screencapture + cliclick primitives
│   │   └── browser.ts      # Playwright browser control + Set-of-Marks
│   ├── utils/
│   │   ├── shell.ts        # run_bash: guarded shell command execution
│   │   └── spinner.ts      # console "working" animation
│   └── scripts/
│       └── setup.ts        # one-time: download Whisper model + build whisper.cpp
├── .env                    # secrets/config (gitignored)
├── .env.example            # template
└── node_modules/nodejs-whisper/cpp/whisper.cpp/
    ├── build/bin/whisper-cli      # compiled STT binary
    └── models/ggml-base.en.bin    # downloaded model
```

---

## Troubleshooting

- **No transcripts / only silence** — grant the terminal microphone permission
  in System Settings → Privacy & Security → Microphone.
- **`whisper-cli` not found** — the build step didn't run; see *First-time setup*.
- **Picks up background noise** — raise `SILENCE_THRESHOLD`.
- **Cuts you off mid-sentence** — raise `SILENCE_MS`.
- **`Broken pipe` errors on Ctrl-C** — harmless; ffmpeg noticing the consumer
  exited during shutdown.
- **Wrong mic** — list devices with the command above and set `AUDIO_DEVICE`.
- **Clicks/keystrokes do nothing** — grant **Accessibility** to your terminal
  (see *Computer control → Required macOS permissions*) and restart it.
- **Screenshots are black** — grant **Screen Recording** to your terminal.
- **Clicks land in the wrong spot** — your display scale isn't 2×; set
  `DISPLAY_SCALE` in `.env` to match (logical = physical ÷ scale).
- **Browser won't launch** — run `bunx playwright install chromium`.
- **Jarvis interrupts itself while speaking** — the mic is hearing its own
  output (echo). Use headphones, or raise `BARGE_IN_THRESHOLD` / `BARGE_IN_MS`.
- **Talking over Jarvis doesn't stop it** — lower `BARGE_IN_THRESHOLD`, or speak
  up; barge-in needs sustained audio above the gate.

---

## Roadmap ideas

- **Wake word** ("Hey Jarvis") via Picovoice Porcupine so it only responds when addressed.
- **Streaming replies** for lower latency.
- **Silero VAD** to replace the energy gate (far fewer false triggers).
- **Higher-quality TTS** (ElevenLabs, Cartesia) in place of `say`.
