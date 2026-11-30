import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { add } from "./tools/add.js";
import { wordStats } from "./tools/word-stats.js";

// This relative path works from both src/ and dist/.
const { name, version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { name: string; version: string };

export const TOOL_REGISTRY = {
  add: "add",
  wordStats: "word_stats",
} as const;

export const PROMPT_REGISTRY = {
  analyzeText: "analyze_text",
} as const;

export const REGISTERED_TOOLS = Object.values(TOOL_REGISTRY);
export const REGISTERED_PROMPTS = Object.values(PROMPT_REGISTRY);

export function createServer(): McpServer {
  const server = new McpServer({ name, version });

  server.registerTool(
    TOOL_REGISTRY.add,
    {
      description: "Add two numbers.",
      inputSchema: { a: z.number(), b: z.number() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ a, b }) => ({ content: [{ type: "text", text: String(add(a, b)) }] }),
  );

  server.registerTool(
    TOOL_REGISTRY.wordStats,
    {
      description: "Count words and Unicode characters, and rank words by frequency (case-insensitive).",
      inputSchema: {
        text: z.string().max(100_000).describe("Text to analyze (up to 100,000 UTF-16 code units)."),
        top: z.number().int().min(1).max(20).default(5).describe("Number of top words to return."),
      },
      outputSchema: {
        wordCount: z.number().int().nonnegative(),
        characterCount: z.number().int().nonnegative(),
        topWords: z.array(z.object({ word: z.string(), count: z.number().int().positive() })),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ text, top }) => {
      const result = wordStats(text, top);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: { ...result },
      };
    },
  );

  server.registerPrompt(
    PROMPT_REGISTRY.analyzeText,
    {
      title: "Analyze text",
      description: "Build a structured prompt to analyze a block of text using the word_stats tool.",
      argsSchema: {
        text: z.string().min(1).max(100_000).describe("Text to analyze."),
        focus: z
          .enum(["summary", "keywords", "tone"])
          .optional()
          .describe("Optional analysis focus: summary, keywords, or tone."),
      },
    },
    ({ text, focus }) => {
      const focusInstruction = focus
        ? `Focus your analysis on ${focus}.`
        : "Provide a concise overview covering key terms, main themes, and tone.";

      return {
        description: "Structured text analysis prompt backed by word_stats.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `First call the \`${TOOL_REGISTRY.wordStats}\` tool on the text below to get exact word counts and top terms.`,
                focusInstruction,
                "",
                "Text:",
                text,
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerResource(
    "server-info",
    "info://server",
    { description: "Server identity, registered tools, and prompts.", mimeType: "application/json" },
    (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(
          { name, version, tools: REGISTERED_TOOLS, prompts: REGISTERED_PROMPTS },
          null,
          2,
        ),
      }],
    }),
  );

  return server;
}
