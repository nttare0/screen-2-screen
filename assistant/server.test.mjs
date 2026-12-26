import { test } from "node:test";
import assert from "node:assert/strict";
import { createAssistantServer } from "./server.mjs";

async function setup(t, overrides = {}) {
  const requests = [];
  const server = createAssistantServer({
    endpoint: "https://provider.example/v1/chat/completions",
    model: "model-a",
    apiKey: "server-secret",
    publicOrigin: "https://room.example",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).includes("/api/whoami"))
        return Response.json({ id: "session-a" });
      return Response.json({ choices: [{ message: { content: "Hello!" } }] });
    },
    ...overrides,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/assistant/chat`;
  const send = (body, headers = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        origin: "https://room.example",
        "x-assistant-request": "1",
        cookie: "session=example",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  return { requests, send };
}
const conversation = { messages: [{ role: "user", content: "Hi" }] };

test("authenticates against Neko, sends only messages to configured provider, never exposes key", async (t) => {
  const { requests, send } = await setup(t);
  const response = await send(conversation);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { content: "Hello!" });
  assert.equal(requests[0].url, "http://neko:8080/api/whoami");
  assert.equal(requests[0].options.headers.cookie, "session=example");
  assert.equal(
    requests[1].options.headers.authorization,
    "Bearer server-secret",
  );
  assert.equal(requests[1].options.redirect, "error");
  assert.deepEqual(
    JSON.parse(requests[1].options.body).messages,
    conversation.messages,
  );
  assert.equal(requests[1].options.headers.cookie, undefined);
});

test("rejects cross-origin, invalid and unauthenticated requests", async (t) => {
  const { requests, send } = await setup(t);
  assert.equal(
    (await send(conversation, { origin: "https://attacker.example" })).status,
    403,
  );
  assert.equal((await send(conversation, { cookie: "" })).status, 401);
  assert.equal(
    (await send({ messages: [{ role: "system", content: "bad" }] })).status,
    400,
  );
  assert.equal(requests.length, 1); // invalid body authenticated, but not forwarded to provider
});

test("does not contact provider if Neko rejects the session", async (t) => {
  let count = 0;
  const { send } = await setup(t, {
    fetchImpl: async () => {
      count++;
      return new Response("", { status: 401 });
    },
  });
  assert.equal((await send(conversation)).status, 401);
  assert.equal(count, 1);
});

test("refuses insecure provider URLs and hides provider errors", async (t) => {
  const invalid = await setup(t, { endpoint: "http://provider.example" });
  assert.equal((await invalid.send(conversation)).status, 503);
  assert.equal(invalid.requests.length, 0);
  const failure = await setup(t, {
    fetchImpl: async (url) =>
      String(url).includes("whoami")
        ? Response.json({ id: "session-a" })
        : new Response("provider-secret", { status: 500 }),
  });
  const response = await failure.send(conversation);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /provider-secret/);
});

test("forwards a screenshot only when explicitly supplied and refuses invalid images", async (t) => {
  const { requests, send } = await setup(t);
  const screen = {
    data: "data:image/jpeg;base64,YWJj",
    width: 800,
    height: 450,
  };
  const response = await send({ ...conversation, screen });
  assert.equal(response.status, 200);
  const sent = JSON.parse(requests[1].options.body);
  assert.equal(sent.messages[0].role, "system");
  assert.match(sent.messages[0].content, /user must approve/);
  assert.deepEqual(sent.messages.at(-1).content[1], {
    type: "image_url",
    image_url: { url: screen.data },
  });
  const invalid = await send({
    ...conversation,
    screen: { ...screen, data: "https://not-a-screenshot.example/image" },
  });
  assert.equal(invalid.status, 400);
  assert.equal(requests.length, 3);
});

test("limits each authenticated Neko session independently", async (t) => {
  let providerCalls = 0;
  const { send } = await setup(t, {
    fetchImpl: async (url, options) => {
      if (String(url).includes("/api/whoami"))
        return Response.json({
          id: options.headers.cookie === "session=b" ? "b" : "a",
        });
      providerCalls++;
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    },
  });
  for (let i = 0; i < 5; i++)
    assert.equal((await send(conversation)).status, 200);
  assert.equal((await send(conversation)).status, 429);
  assert.equal((await send(conversation, { cookie: "session=b" })).status, 200);
  assert.equal(providerCalls, 6);
});

test("refuses malformed whoami identities rather than sharing an anonymous quota", async (t) => {
  let calls = 0;
  const { send } = await setup(t, {
    fetchImpl: async () => {
      calls++;
      return Response.json({});
    },
  });
  assert.equal((await send(conversation)).status, 503);
  assert.equal(calls, 1);
});

test("adapts an explicitly configured Anthropic messages API including vision", async (t) => {
  const requests = [];
  const { send } = await setup(t, {
    providerKind: "anthropic",
    endpoint: "https://provider.example/v1/messages",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).includes("whoami")) return Response.json({ id: "me" });
      return Response.json({
        content: [{ type: "text", text: "hello from provider" }],
      });
    },
  });
  const response = await send({
    ...conversation,
    screen: { data: "data:image/jpeg;base64,YWJj", width: 800, height: 450 },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { content: "hello from provider" });
  assert.equal(requests[1].options.headers["x-api-key"], "server-secret");
  assert.equal(requests[1].options.headers["anthropic-version"], "2023-06-01");
  assert.equal(requests[1].options.headers.authorization, undefined);
  const body = JSON.parse(requests[1].options.body);
  assert.match(body.system, /user must approve/);
  assert.deepEqual(body.messages[0].content[1], {
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: "YWJj" },
  });
});

test("uses real HTTP sockets for authentication and provider requests without leaking credentials", async (t) => {
  const { createServer } = await import("node:http");
  let providerCount = 0;
  let authHeader;
  let providerHeaders;
  let providerPayload;
  const neko = createServer((req, res) => {
    authHeader = req.headers.authorization;
    if (req.url !== "/api/whoami" || authHeader !== "Bearer room-token") {
      res.writeHead(401).end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "room-session", profile: {}, state: {} }));
  });
  const provider = createServer(async (req, res) => {
    providerCount++;
    providerHeaders = req.headers;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    providerPayload = JSON.parse(Buffer.concat(chunks));
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "socket response" } }],
      }),
    );
  });
  await Promise.all(
    [neko, provider].map(
      (server) =>
        new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)),
    ),
  );
  t.after(() => {
    neko.close();
    provider.close();
  });
  const { send } = await setup(t, {
    nekoUrl: `http://127.0.0.1:${neko.address().port}`,
    // Keep the actual HTTP implementation and authentication path; substitute only
    // the fake provider's destination because production requires HTTPS.
    fetchImpl: (url, options) =>
      fetch(
        String(url).startsWith("https://provider.example/")
          ? `http://127.0.0.1:${provider.address().port}/v1/chat/completions`
          : url,
        options,
      ),
  });
  const denied = await send(conversation, {
    cookie: "",
    authorization: "Bearer wrong",
  });
  assert.equal(denied.status, 401);
  assert.equal(providerCount, 0);
  const response = await send(conversation, {
    cookie: "",
    authorization: "Bearer room-token",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { content: "socket response" });
  assert.equal(authHeader, "Bearer room-token");
  assert.equal(providerHeaders.authorization, "Bearer server-secret");
  assert.equal(providerHeaders.cookie, undefined);
  assert.deepEqual(providerPayload.messages, conversation.messages);
});
