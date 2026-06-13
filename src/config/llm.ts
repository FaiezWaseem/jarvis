// Shared OpenAI-compatible client + model id, configured from .env.
// Bun loads .env automatically.

import OpenAI from "openai";

export const llm = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL: process.env.OPENAI_BASE_URL, // undefined → api.openai.com
});

export const MODEL = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
