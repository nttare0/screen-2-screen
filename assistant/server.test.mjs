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
        return new Response("{}", { status: 200 });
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
        ? new Response("{}")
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
