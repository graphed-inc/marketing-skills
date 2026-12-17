import type { Engine } from "./inputs.js";

const TOKENS_PER_SONAR_ANSWER = 1500;
const TOKENS_PER_CLAUDE_ANSWER = 1800;

export const engineConfigs = {
  chatgpt: {
    name: "ChatGPT",
    tool: "cloro:monitor/chatgpt",
    via: "cloro",
    available: true,
  },
  aio: {
    name: "Google AI Overview",
    tool: "cloro:monitor/google",
    via: "cloro",
    available: true,
  },
  aimode: {
    name: "Google AI Mode",
    tool: "cloro:monitor/aimode",
    via: "cloro",
    available: true,
  },
  gemini: {
    name: "Gemini",
    tool: "cloro:monitor/gemini",
    via: "cloro",
    available: true,
  },
  copilot: {
    name: "Copilot",
    tool: "cloro:monitor/bing/aimode",
    via: "cloro",
    available: true,
  },
  "meta-ai": {
    name: "Meta AI",
    tool: "cloro:monitor/meta-ai",
    via: "cloro",
    available: true,
  },
  perplexity: {
    name: "Perplexity",
    model: "perplexity/sonar",
    maxTokens: TOKENS_PER_SONAR_ANSWER,
    via: "llm",
    available: false,
  },
  claude: {
    name: "Claude",
    model: "anthropic/claude-haiku-4.5:online",
    maxTokens: TOKENS_PER_CLAUDE_ANSWER,
    via: "llm",
    available: false,
  },
} as const;

export function availableEngines(engines: readonly Engine[]) {
  return engines.filter((engine) => engineConfigs[engine].available);
}
