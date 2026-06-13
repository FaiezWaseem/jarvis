// Desktop control primitives — screen capture + keyboard/mouse via `cliclick`.
//
// Coordinates everywhere are in LOGICAL POINTS (the same space `cliclick` uses).
// `screenshot()` downscales the (Retina, 2×) capture to the logical point width,
// so coordinates the vision model reads off the image map 1:1 to clicks.
//
// Requires macOS permissions for the host terminal:
//   • Screen Recording  (screencapture)
//   • Accessibility     (cliclick input)

import { $ } from "bun";

export interface Screenshot {
  path: string;
  width: number; // logical points
  height: number;
}

let cachedSize: { w: number; h: number } | null = null;

// Retina backing scale (physical px per logical point). Override via env if
// auto-detection is wrong for your display. Almost always 2 on Apple Silicon.
const DISPLAY_SCALE = Number(process.env.DISPLAY_SCALE) || 2;

async function pixelDims(path: string): Promise<{ w: number; h: number }> {
  const out = await $`sips -g pixelWidth -g pixelHeight ${path}`.text();
  const w = Number(out.match(/pixelWidth:\s*(\d+)/)?.[1] ?? 0);
  const h = Number(out.match(/pixelHeight:\s*(\d+)/)?.[1] ?? 0);
  return { w, h };
}

/** Logical screen size in points (main display). Cached after first capture. */
export async function screenSizePoints(): Promise<{ w: number; h: number }> {
  if (cachedSize) return cachedSize;
  await screenshot(); // populates cachedSize from the real captured image
  return cachedSize!;
}

/**
 * Capture the main display, downscaled by the backing scale so 1 image pixel
 * == 1 logical point. Returns the PNG path and its (logical) dimensions.
 */
export async function screenshot(): Promise<Screenshot> {
  const raw = "/tmp/jarvis-screen-raw.png";
  const out = "/tmp/jarvis-screen.png";
  // -x: silent capture. Captures the main display.
  await $`screencapture -x -t png ${raw}`.quiet();

  const phys = await pixelDims(raw);
  const targetW = Math.round(phys.w / DISPLAY_SCALE);
  await $`sips --resampleWidth ${targetW} ${raw} --out ${out}`.quiet();

  const dims = await pixelDims(out); // actual resampled size == logical points
  cachedSize = { w: dims.w, h: dims.h };
  return { path: out, width: dims.w, height: dims.h };
}

/** Read a screenshot file as a base64 data URL for vision models. */
export async function toDataUrl(path: string): Promise<string> {
  const b64 = Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64");
  return `data:image/png;base64,${b64}`;
}

// ── Mouse ──────────────────────────────────────────────────────────────────
const r = (n: number) => Math.round(n);

export async function moveTo(x: number, y: number) {
  await $`cliclick m:${r(x)},${r(y)}`.quiet();
}
export async function click(x: number, y: number) {
  await $`cliclick c:${r(x)},${r(y)}`.quiet();
}
export async function doubleClick(x: number, y: number) {
  await $`cliclick dc:${r(x)},${r(y)}`.quiet();
}
export async function rightClick(x: number, y: number) {
  await $`cliclick rc:${r(x)},${r(y)}`.quiet();
}

// ── Keyboard ─────────────────────────────────────────────────────────────────
export async function typeText(text: string) {
  // `t:` types a literal string (handles spaces/punctuation).
  await $`cliclick w:5 t:${text}`.quiet();
}

// Map friendly key names to cliclick key codes for `kp:` (key-press).
const KEY_ALIAS: Record<string, string> = {
  enter: "return",
  return: "return",
  tab: "tab",
  esc: "esc",
  escape: "esc",
  space: "space",
  delete: "delete",
  backspace: "delete",
  up: "arrow-up",
  down: "arrow-down",
  left: "arrow-left",
  right: "arrow-right",
  pageup: "page-up",
  pagedown: "page-down",
  home: "home",
  end: "end",
};
const MODIFIERS: Record<string, string> = {
  cmd: "cmd", command: "cmd", "⌘": "cmd",
  ctrl: "ctrl", control: "ctrl",
  alt: "alt", option: "alt", opt: "alt",
  shift: "shift",
};

/**
 * Press a key or a chord like "cmd+t", "cmd+shift+t", "enter", "a".
 * Modifiers are held down around the final key/character.
 */
export async function pressKey(combo: string) {
  const parts = combo.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  const mods = parts.filter((p) => MODIFIERS[p]).map((p) => MODIFIERS[p]);
  const keys = parts.filter((p) => !MODIFIERS[p]);
  const key = keys[keys.length - 1] ?? "";

  if (mods.length) {
    const down = mods.map((m) => `kd:${m}`).join(" ");
    const up = mods.map((m) => `ku:${m}`).join(" ");
    if (KEY_ALIAS[key]) {
      await $`cliclick ${{ raw: down }} kp:${KEY_ALIAS[key]} ${{ raw: up }}`.quiet();
    } else {
      // a literal character with modifiers (e.g. cmd+t)
      await $`cliclick ${{ raw: down }} t:${key} ${{ raw: up }}`.quiet();
    }
  } else if (KEY_ALIAS[key]) {
    await $`cliclick kp:${KEY_ALIAS[key]}`.quiet();
  } else {
    await $`cliclick t:${key}`.quiet();
  }
}

// ── Scroll ───────────────────────────────────────────────────────────────────
/** Scroll vertically. Positive = down. Uses arrow/page keys (cliclick has no wheel). */
export async function scroll(amount: number) {
  const key = amount >= 0 ? "page-down" : "page-up";
  const times = Math.min(5, Math.max(1, Math.round(Math.abs(amount) / 400) || 1));
  for (let i = 0; i < times; i++) await $`cliclick kp:${key}`.quiet();
}

/** Heuristic: a fully black screenshot usually means Screen Recording is denied. */
export async function looksBlank(path: string): Promise<boolean> {
  // Compare file against a re-encoded all-black image is overkill; instead check
  // the PNG isn't suspiciously tiny (denied captures are often a few hundred bytes).
  const size = (await Bun.file(path).arrayBuffer()).byteLength;
  return size < 2048;
}
