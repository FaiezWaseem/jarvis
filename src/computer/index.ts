// Computer-use loop — the "do stuff on the screen" engine.
//
// Given a task, it repeatedly: observes (screenshot, or browser page with
// numbered marks) → asks the vision model for ONE action → executes it →
// observes again, until the model calls `done` or we hit MAX_STEPS.
//
// Desktop actions use pixel/point coordinates (desktop.ts). Browser actions use
// Set-of-Marks element numbers (browser.ts) — reliable, no pixel guessing.

import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { llm, MODEL } from "../config/llm";
import { updateSpinner } from "../utils/spinner";
import * as desktop from "./desktop";
import * as browser from "./browser";

const MAX_STEPS = 20;

// ── Action tools the vision model may call (exactly one per turn) ──────────
const ACTIONS: ChatCompletionTool[] = [
  fn("click", "Click at screen point (x,y) in the current desktop screenshot.", {
    x: { type: "number" }, y: { type: "number" },
  }, ["x", "y"]),
  fn("double_click", "Double-click at desktop point (x,y).", {
    x: { type: "number" }, y: { type: "number" },
  }, ["x", "y"]),
  fn("right_click", "Right-click at desktop point (x,y).", {
    x: { type: "number" }, y: { type: "number" },
  }, ["x", "y"]),
  fn("type_text", "Type a literal string at the current focus.", {
    text: { type: "string" },
  }, ["text"]),
  fn("press_key", "Press a key or chord, e.g. 'enter', 'cmd+space', 'cmd+t'.", {
    keys: { type: "string" },
  }, ["keys"]),
  fn("scroll", "Scroll vertically; positive = down, negative = up.", {
    amount: { type: "number" },
  }, ["amount"]),
  fn("open_browser", "Open the controllable web browser (use for web tasks).", {}),
  fn("browser_goto", "Navigate the browser to a URL.", {
    url: { type: "string" },
  }, ["url"]),
  fn("browser_click", "Click the browser element with this mark number.", {
    mark: { type: "number" },
  }, ["mark"]),
  fn("browser_fill", "Type text into the browser element with this mark number.", {
    mark: { type: "number" }, text: { type: "string" },
  }, ["mark", "text"]),
  fn("browser_key", "Press a key in the browser, e.g. 'Enter'.", {
    keys: { type: "string" },
  }, ["keys"]),
  fn("switch_to_desktop", "Leave browser view and look at the desktop again.", {}),
  fn("done", "The task is complete. Provide a one-sentence summary.", {
    summary: { type: "string" },
  }, ["summary"]),
];

function fn(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): ChatCompletionTool {
  return {
    type: "function",
    function: { name, description, parameters: { type: "object", properties, required } },
  };
}

const SYSTEM = `You are Jarvis's computer-use engine. You control a real macOS computer to accomplish the user's task.

Rules:
- Each turn you receive a screenshot of the current state. Choose exactly ONE action by calling a tool.
- For web tasks, call open_browser first, then use browser_goto / browser_click / browser_fill / browser_key. In browser views, interactive elements are outlined with pink numbered tags — click them by their mark number. Do NOT use pixel clicks in the browser.
- For desktop apps, use click/double_click/type_text/press_key. Coordinates are ABSOLUTE POINTS in the screenshot's own pixel space (e.g. for a 1440x900 image, the center is 720,450) — never 0–1 fractions. To launch an app: press_key 'cmd+space', type_text the name, press_key 'enter'.
- Work in small steps and verify via the next screenshot. When the goal is achieved, call done with a short summary.
- If something looks wrong or blocked, adapt; don't repeat the same failing action.`;

type State = { inBrowser: boolean };

/** Build the observation (image + context) for the current state. */
async function observe(state: State): Promise<ChatCompletionMessageParam> {
  if (state.inBrowser && (await browser.isOpen())) {
    const { path, marks } = await browser.marks();
    const list = marks.length
      ? marks.map((m) => `[${m.n}] <${m.role}> ${m.label || "(no label)"}`).join("\n")
      : "(no interactive elements detected)";
    return {
      role: "user",
      content: [
        { type: "text", text: `Browser view. Interactive elements:\n${list}` },
        { type: "image_url", image_url: { url: await desktop.toDataUrl(path) } },
      ],
    };
  }
  const shot = await desktop.screenshot();
  return {
    role: "user",
    content: [
      { type: "text", text: `Desktop view, ${shot.width}x${shot.height} points. Click using these coordinates.` },
      { type: "image_url", image_url: { url: await desktop.toDataUrl(shot.path) } },
    ],
  };
}

/** Resolve click coords: if both look normalized (0..1), scale to screen points. */
async function resolveXY(x: number, y: number): Promise<{ x: number; y: number }> {
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
    const { w, h } = await desktop.screenSizePoints();
    return { x: x * w, y: y * h };
  }
  return { x, y };
}

/** Execute one action; return a short result string for the model. */
async function execute(name: string, args: any, state: State): Promise<string> {
  switch (name) {
    case "click": { const p = await resolveXY(args.x, args.y); await desktop.click(p.x, p.y); return `Clicked (${Math.round(p.x)},${Math.round(p.y)}).`; }
    case "double_click": { const p = await resolveXY(args.x, args.y); await desktop.doubleClick(p.x, p.y); return `Double-clicked (${Math.round(p.x)},${Math.round(p.y)}).`; }
    case "right_click": { const p = await resolveXY(args.x, args.y); await desktop.rightClick(p.x, p.y); return `Right-clicked (${Math.round(p.x)},${Math.round(p.y)}).`; }
    case "type_text": await desktop.typeText(args.text); return `Typed "${args.text}".`;
    case "press_key": await desktop.pressKey(args.keys); return `Pressed ${args.keys}.`;
    case "scroll": await desktop.scroll(args.amount); return `Scrolled ${args.amount}.`;
    case "open_browser": await browser.ensureBrowser(); state.inBrowser = true; return "Browser opened.";
    case "browser_goto": { state.inBrowser = true; return await browser.goto(args.url); }
    case "browser_click": return await browser.clickMark(args.mark);
    case "browser_fill": return await browser.fillMark(args.mark, args.text);
    case "browser_key": return await browser.pressKey(args.keys);
    case "switch_to_desktop": state.inBrowser = false; return "Looking at the desktop.";
    default: return `Unknown action: ${name}`;
  }
}

const ICON: Record<string, string> = {
  click: "🖱", double_click: "🖱", right_click: "🖱", type_text: "⌨️", press_key: "⌨️",
  scroll: "🖱", open_browser: "🌐", browser_goto: "🌐", browser_click: "🌐",
  browser_fill: "⌨️", browser_key: "⌨️", switch_to_desktop: "🖥", done: "✅",
};

export async function useComputer(task: string): Promise<string> {
  const state: State = { inBrowser: false };
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: `Task: ${task}` },
    await observe(state),
  ];

  let lastAction = "";
  let repeats = 0;

  for (let step = 0; step < MAX_STEPS; step++) {
    updateSpinner(`Looking… (step ${step + 1})`);
    const res = await llm.chat.completions.create({
      model: MODEL,
      messages,
      tools: ACTIONS,
      tool_choice: "required",
    });
    const msg = res.choices[0]?.message;
    if (!msg) return "The computer-use engine got no response.";
    messages.push(msg);

    const calls = msg.tool_calls?.filter((c) => c.type === "function") ?? [];
    if (!calls.length) {
      // Model replied with text instead of an action — nudge and continue.
      messages.push({ role: "user", content: "Please call one action tool." });
      continue;
    }

    // Execute only the first action, then re-observe (one observe→act per turn).
    const [first, ...rest] = calls;
    if (!first) continue;
    let args: any = {};
    try {
      args = first.function.arguments ? JSON.parse(first.function.arguments) : {};
    } catch { /* leave args empty */ }

    if (first.function.name === "done") {
      messages.push({ role: "tool", tool_call_id: first.id, content: "done" });
      const summary = (args.summary as string) || "Task finished.";
      console.log(`  ✅ ${summary}`);
      return summary;
    }

    const label = `${ICON[first.function.name] ?? "▶"} ${first.function.name} ${JSON.stringify(args)}`;
    console.log(`  ${label}`);
    updateSpinner(label);

    let result: string;
    try {
      result = await execute(first.function.name, args, state);
    } catch (err) {
      result = `Action failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    messages.push({ role: "tool", tool_call_id: first.id, content: result });

    // Detect a stuck loop (same action repeated) and nudge the model.
    const sig = `${first.function.name}:${first.function.arguments}`;
    repeats = sig === lastAction ? repeats + 1 : 0;
    lastAction = sig;
    if (repeats >= 2) {
      messages.push({
        role: "user",
        content:
          "That same action isn't making progress. Try a different approach — " +
          "for web tasks use open_browser/browser_goto/browser_click; coordinates " +
          "must be absolute points from the screenshot, not 0–1 fractions.",
      });
      repeats = 0;
    }

    // Satisfy the API contract for any extra calls we chose not to run.
    for (const c of rest) {
      messages.push({ role: "tool", tool_call_id: c.id, content: "Skipped; re-observe and act one step at a time." });
    }

    // Give the model a fresh view for the next decision.
    messages.push(await observe(state));
  }

  return `Stopped after ${MAX_STEPS} steps without finishing. Partial progress may have been made.`;
}
