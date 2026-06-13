// Shell access for the agent — run bash commands and capture the output.
//
// This is powerful and runs autonomously from voice, so it has guards:
//   • a timeout (commands can't hang forever)
//   • output truncation (so a huge dump doesn't blow up the context)
//   • a refusal list for a few catastrophic patterns, overridable with
//     JARVIS_ALLOW_DANGEROUS=1 in .env
// Every command is printed to the console before it runs.

const TIMEOUT_MS = Number(process.env.BASH_TIMEOUT_MS) || 60_000;
const MAX_OUTPUT = 6000; // chars returned to the model

// Obviously destructive commands we refuse by default.
const DANGEROUS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, // rm -rf / -fr
  /\bmkfs\b/i,
  /\bdd\b[^\n]*\bof=\/dev\//i,
  /\b(shutdown|reboot|halt)\b/i,
  /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, // fork bomb
  />\s*\/dev\/(sd|disk|rdisk)/i,
  /\bdiskutil\s+(erase|reformat)/i,
];

function blocked(command: string): boolean {
  if (process.env.JARVIS_ALLOW_DANGEROUS === "1") return false;
  return DANGEROUS.some((re) => re.test(command));
}

export interface BashResult {
  ok: boolean;
  text: string; // combined, truncated output (or a refusal/error note)
}

export async function runBash(command: string): Promise<BashResult> {
  if (blocked(command)) {
    return {
      ok: false,
      text:
        `Refused: "${command}" matches a destructive pattern. ` +
        `Set JARVIS_ALLOW_DANGEROUS=1 to override.`,
    };
  }

  console.log(`  $ ${command}`);

  const proc = Bun.spawn(["bash", "-lc", command], {
    stdout: "pipe",
    stderr: "pipe",
  });

  // Kill the process if it exceeds the timeout.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, TIMEOUT_MS);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);

    let body = [stdout, stderr].filter(Boolean).join("\n").trim();
    if (body.length > MAX_OUTPUT) {
      body = body.slice(0, MAX_OUTPUT) + `\n…(truncated, ${body.length} chars total)`;
    }
    if (timedOut) {
      return { ok: false, text: `Timed out after ${TIMEOUT_MS}ms.\n${body}`.trim() };
    }
    const status = code === 0 ? "" : `(exit ${code})\n`;
    return { ok: code === 0, text: (status + (body || "(no output)")).trim() };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, text: `Failed to run: ${err instanceof Error ? err.message : String(err)}` };
  }
}
