// Tiny console spinner so the user knows Jarvis is working (thinking / running
// a tool). Renders on a single line and clears itself when stopped.

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

let timer: ReturnType<typeof setInterval> | null = null;
let label = "";
let frame = 0;

function render() {
  // \r returns to line start; trailing spaces wipe leftovers from a longer label.
  process.stdout.write(`\r${FRAMES[frame]} ${label}          \r${FRAMES[frame]} ${label}`);
  frame = (frame + 1) % FRAMES.length;
}

/** Start the spinner, or just change the text if it's already running. */
export function startSpinner(text: string) {
  label = text;
  if (timer) return;
  frame = 0;
  render();
  timer = setInterval(render, 80);
}

/** Update the spinner's text without restarting the animation. */
export function updateSpinner(text: string) {
  label = text;
}

/** Stop the spinner and clear the line so the next output starts clean. */
export function stopSpinner() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  process.stdout.write("\r\x1b[2K"); // carriage return + clear entire line
}
