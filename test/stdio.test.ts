import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const stdioEntrypoint = fileURLToPath(new URL("../dist/stdio.js", import.meta.url));

test("compiled stdio server works end-to-end over StdioClientTransport", { timeout: 10_000 }, async (t) => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [stdioEntrypoint],
    stderr: "pipe",
  });
  const client = new Client({ name: "stdio-smoke-test", version: "1.0.0" });

  t.after(async () => {
    await client.close();
  });

  await client.connect(transport);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["add", "word_stats"]);

  const sum = await client.callTool({ name: "add", arguments: { a: 19, b: 23 } });
  assert.deepEqual(sum.content, [{ type: "text", text: "42" }]);

  const { contents } = await client.readResource({ uri: "info://server" });
  assert.ok(contents[0] && "text" in contents[0]);
  const info = JSON.parse(contents[0].text) as { name: string; tools: string[]; prompts: string[] };
  assert.equal(info.name, "mcp-server-template");
  assert.deepEqual(info.tools, ["add", "word_stats"]);
  assert.deepEqual(info.prompts, ["analyze_text"]);

  const prompt = await client.getPrompt({
    name: "analyze_text",
    arguments: { text: "Stdio transport works cleanly.", focus: "summary" },
  });
  assert.equal(prompt.messages.length, 1);
  assert.equal(prompt.messages[0]?.content.type, "text");
  if (prompt.messages[0]?.content.type === "text") {
    assert.ok(prompt.messages[0].content.text.includes("Focus your analysis on summary."));
  }
});

test("compiled stdio server shuts down cleanly on SIGTERM", { timeout: 10_000 }, async () => {
  const child = spawn(process.execPath, [stdioEntrypoint], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Give the process a moment to initialize and register signal handlers.
  await new Promise((resolve) => setTimeout(resolve, 250));
  child.kill("SIGTERM");

  const [code, signal] = (await once(child, "exit")) as [number | null, NodeJS.Signals | null];
  assert.equal(code, 0);
  assert.equal(signal, null);
});
