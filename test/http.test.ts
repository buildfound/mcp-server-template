import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  DEFAULT_HEADERS_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  createHttpServer,
} from "../src/http.js";

test("real HTTP transport works without sessions and rejects unsafe requests", { timeout: 10_000 }, async (t) => {
  const server = createHttpServer();
  assert.equal(server.requestTimeout, DEFAULT_REQUEST_TIMEOUT_MS);
  assert.equal(server.headersTimeout, DEFAULT_HEADERS_TIMEOUT_MS);

  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
  for (const method of ["GET", "DELETE", "PUT"]) {
    const response = await fetch(`${base}/mcp`, { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "POST");
    await response.text();
  }
  const unknown = await fetch(`${base}/missing`);
  assert.equal(unknown.status, 404);
  await unknown.text();
  const unsafeHeaders: Record<string, string>[] = [
    { Host: "attacker.example" }, { Origin: "https://attacker.example" },
  ];
  for (const headers of unsafeHeaders) {
    // node:http preserves a custom Host header; fetch can replace it.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(`${base}/mcp`, { method: "POST", headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, 403);
  }
  const malformed = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  await malformed.text();

  // Separate clients share the endpoint, but never a transport or session.
  await Promise.all([1, 2].map(async (n) => {
    const client = new Client({ name: `http-test-${n}`, version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`));
    try {
      await client.connect(transport);
      assert.equal(transport.sessionId, undefined);
      assert.equal((await client.listTools()).tools.length, 2);
      const sum = await client.callTool({ name: "add", arguments: { a: n, b: 10 } });
      assert.deepEqual(sum.content, [{ type: "text", text: String(n + 10) }]);
      const stats = await client.callTool({ name: "word_stats", arguments: { text: "one one two" } });
      assert.deepEqual(stats.structuredContent, {
        wordCount: 3, characterCount: 11,
        topWords: [{ word: "one", count: 2 }, { word: "two", count: 1 }],
      });
      assert.equal((await client.listResources()).resources[0]?.uri, "info://server");
      assert.equal((await client.readResource({ uri: "info://server" })).contents.length, 1);
      assert.equal((await client.listPrompts()).prompts[0]?.name, "analyze_text");
    } finally {
      await client.close();
    }
  }));
});

test("HTTP transport enforces optional MCP_AUTH_TOKEN bearer authentication", { timeout: 10_000 }, async (t) => {
  const token = "super-secret-mcp-token-123";
  const server = createHttpServer("127.0.0.1", { authToken: token });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  // Health remains open for readiness probes.
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  await health.text();

  // Missing Authorization header -> 401
  const missingAuth = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(missingAuth.status, 401);
  assert.ok(missingAuth.headers.get("www-authenticate")?.includes("Bearer"));
  await missingAuth.text();

  // Wrong bearer token -> 401
  const wrongAuth = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer wrong-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(wrongAuth.status, 401);
  await wrongAuth.text();

  // Non-Bearer scheme -> 401
  const basicAuth = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Basic ${Buffer.from(`user:${token}`).toString("base64")}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(basicAuth.status, 401);
  await basicAuth.text();

  // Valid bearer token -> 200 and full MCP sessionless round-trip
  const validInit = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "auth-raw-test", version: "1.0.0" },
      },
    }),
  });
  assert.equal(validInit.status, 200);
  await validInit.text();

  const client = new Client({ name: "auth-sdk-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  try {
    await client.connect(transport);
    const sum = await client.callTool({ name: "add", arguments: { a: 7, b: 8 } });
    assert.deepEqual(sum.content, [{ type: "text", text: "15" }]);
  } finally {
    await client.close();
  }
});
