// Jarvis brain — an OpenAI-compatible chat agent with tool calling.
//
// Reads OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL from .env
// (Bun loads .env automatically). Maintains conversation history and runs
// a tool-calling loop so the assistant can take real actions, not just talk.

import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { llm, MODEL } from "./config/llm";
import { startSpinner, updateSpinner, stopSpinner } from "./utils/spinner";
import { useComputer } from "./computer";
import { runBash } from "./utils/shell";

// ── Tools the agent can call ──────────────────────────────────────────────
// Add new tools here: declare the schema in `tools`, implement in `executors`.
const tools: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_current_time",
      description: "Get the current local date and time.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "open_app",
      description: "Open a macOS application by name, e.g. 'Safari', 'Notes'.",
      parameters: {
        type: "object",
        properties: { name: { type: "string", description: "App name" } },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "open_url",
      description: "Open a URL in the default browser.",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "Full https URL" } },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_bash",
      description:
        "Run a bash/terminal command on the user's macOS machine and return its " +
        "output. Use for anything scriptable: file operations, git, network " +
        "checks, system info, launching CLI tools, package installs, etc. " +
        "Prefer this over use_computer when a command can do the job.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "The shell command to execute." },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "use_computer",
      description:
        "Control the computer to accomplish a task that needs the screen, " +
        "mouse, keyboard, or a web browser — e.g. 'search YouTube for lofi and " +
        "play the first result', 'open Notes and write a memo', 'fill out the " +
        "form on this page'. Describe the full goal; it runs autonomously and " +
        "returns a summary of what it did.",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "The complete task to carry out on the computer.",
          },
        },
        required: ["task"],
      },
    },
  },
];

const executors: Record<string, (args: any) => Promise<string>> = {
  async get_current_time() {
    return new Date().toLocaleString();
  },
  async open_app({ name }: { name: string }) {
    await Bun.$`open -a ${name}`.quiet();
    return `Opened ${name}.`;
  },
  async open_url({ url }: { url: string }) {
    if (!/^https?:\/\//.test(url)) return `Refused: "${url}" is not an http(s) URL.`;
    await Bun.$`open ${url}`.quiet();
    return `Opened ${url}.`;
  },
  async use_computer({ task }: { task: string }) {
    return await useComputer(task);
  },
  async run_bash({ command }: { command: string }) {
    const { text } = await runBash(command);
    return text;
  },
};

// ── Conversation state ─────────────────────────────────────────────────────
const history: ChatCompletionMessageParam[] = [
  {
    role: "system",
    content:
      "You are Jarvis, a concise spoken voice assistant. Replies are read " +
      "aloud, so keep them short and natural — one or two sentences, no " +
      "markdown, lists, or emoji. Use tools to take real actions when asked. " +
      "You can run shell commands with run_bash for scriptable tasks (files, " +
      "git, system info, CLI tools). " +
      "For anything that needs control of the screen, apps, mouse/keyboard, or " +
      "web browsing, call use_computer with a clear, complete task description. " +
      "If you took an action, confirm it briefly.",
  },
];

// ── Agent loop: chat → run any tool calls → chat again → final text ────────
export async function runAgent(userText: string): Promise<string> {
  history.push({ role: "user", content: userText });

  try {
    for (let step = 0; step < 6; step++) {
      startSpinner("Thinking…");
      const res = await llm.chat.completions.create({
        model: MODEL,
        messages: history,
        tools,
        tool_choice: "auto",
      });

      const msg = res.choices[0]?.message;
      if (!msg) return "Sorry, I didn't get a response.";
      history.push(msg);

      if (!msg.tool_calls?.length) {
        return msg.content?.trim() || "";
      }

      // Execute each requested tool and feed results back into the conversation.
      for (const call of msg.tool_calls) {
        if (call.type !== "function") continue;
        updateSpinner(`Running ${call.function.name}…`);
        const fn = executors[call.function.name];
        let result: string;
        try {
          const args = call.function.arguments
            ? JSON.parse(call.function.arguments)
            : {};
          result = fn ? await fn(args) : `Unknown tool: ${call.function.name}`;
        } catch (err) {
          result = `Tool error: ${err instanceof Error ? err.message : String(err)}`;
        }
        history.push({
          role: "tool",
          tool_call_id: call.id,
          content: result,
        });
      }
    }

    return "I got stuck running tools — let's try that again.";
  } finally {
    stopSpinner();
  }
}
