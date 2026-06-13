// Browser control via Playwright — DOM-based, so the agent acts on real
// elements instead of guessing pixels. The key idea is "Set-of-Marks": we tag
// every interactive element with a number, screenshot the page, and let the
// model pick a number to click/fill. Far more reliable than pixel clicking.

import { chromium, type Browser, type Page } from "playwright";

let browser: Browser | null = null;
let page: Page | null = null;

export interface Mark {
  n: number;
  role: string; // tag/role, e.g. "a", "button", "input"
  label: string; // visible text / placeholder / aria-label, truncated
}

/** Launch (once) a visible Chromium and return the active page. */
export async function ensureBrowser(): Promise<Page> {
  if (browser && page && !page.isClosed()) return page;
  browser = await chromium.launch({ headless: false, args: ["--start-maximized"] });
  const ctx = await browser.newContext({ viewport: null });
  page = await ctx.newPage();
  return page;
}

export async function goto(url: string): Promise<string> {
  const p = await ensureBrowser();
  const target = /^https?:\/\//.test(url) ? url : `https://${url}`;
  await p.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return `Navigated to ${p.url()} — "${await p.title()}"`;
}

export async function isOpen(): Promise<boolean> {
  return !!(browser && page && !page.isClosed());
}

// Injected in the page to find interactive elements and overlay numbered tags.
// Returns the mark list; the boxes are drawn so they show up in the screenshot.
function markElements(): Mark[] {
  document.querySelectorAll(".jarvis-mark").forEach((e) => e.remove());
  const sel =
    "a, button, input, textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [onclick], [contenteditable=true]";
  const els = Array.from(document.querySelectorAll(sel)) as HTMLElement[];
  const marks: Mark[] = [];
  let n = 1;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth)
      continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || +style.opacity === 0)
      continue;
    el.setAttribute("data-jarvis-mark", String(n));
    const label = (
      el.innerText ||
      (el as HTMLInputElement).value ||
      (el as HTMLInputElement).placeholder ||
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      ""
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 60);
    marks.push({ n, role: el.tagName.toLowerCase(), label });
    const box = document.createElement("div");
    box.className = "jarvis-mark";
    box.style.cssText =
      `position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #ff007f;` +
      `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;`;
    const tag = document.createElement("div");
    tag.textContent = String(n);
    tag.style.cssText =
      "position:absolute;top:-2px;left:-2px;background:#ff007f;color:#fff;font:bold 11px monospace;padding:0 3px;";
    box.appendChild(tag);
    document.body.appendChild(box);
    n++;
  }
  return marks;
}

/** Tag interactive elements, screenshot the page, and return the mark list. */
export async function marks(): Promise<{ path: string; marks: Mark[] }> {
  const p = await ensureBrowser();
  const list = await p.evaluate(markElements);
  const path = "/tmp/jarvis-browser.png";
  await p.screenshot({ path });
  return { path, marks: list };
}

async function locator(n: number) {
  const p = await ensureBrowser();
  return p.locator(`[data-jarvis-mark="${n}"]`).first();
}

export async function clickMark(n: number): Promise<string> {
  await (await locator(n)).click({ timeout: 8000 });
  await settle();
  return `Clicked mark ${n}.`;
}

export async function fillMark(n: number, text: string): Promise<string> {
  const el = await locator(n);
  await el.click({ timeout: 8000 });
  await el.fill(text, { timeout: 8000 });
  return `Filled mark ${n} with "${text}".`;
}

export async function pressKey(keys: string): Promise<string> {
  const p = await ensureBrowser();
  // Playwright key syntax: "Enter", "Control+L". Pass through common names.
  await p.keyboard.press(keys);
  await settle();
  return `Pressed ${keys}.`;
}

/** Visible page text, truncated — for when the model needs to read content. */
export async function readText(limit = 3000): Promise<string> {
  const p = await ensureBrowser();
  const text = await p.evaluate(() => document.body.innerText);
  return text.replace(/\n{3,}/g, "\n\n").slice(0, limit);
}

export async function close(): Promise<void> {
  await browser?.close().catch(() => {});
  browser = null;
  page = null;
}

async function settle() {
  if (!page) return;
  await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
}
