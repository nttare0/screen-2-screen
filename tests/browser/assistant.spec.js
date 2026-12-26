import { test, expect } from "@playwright/test";

test("previews a screenshot, requests consent and approves exactly one suggested action", async ({
  page,
}) => {
  let requests = 0;
  let sent;
  await page.route("**/assistant/chat", async (route) => {
    requests++;
    sent = route.request().postDataJSON();
    await route.fulfill({
      json: {
        content: JSON.stringify({
          explanation: "Click the target",
          action: { type: "click", x: 200, y: 100 },
        }),
      },
    });
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const fixture = await import("/src/test/assistant-fixture.jsx");
    fixture.mountAssistantFixture();
  });
  const assistant = page.getByTestId("assistant");
  await assistant.getByLabel("Message the assistant").fill("Click the target");
  await assistant.getByRole("checkbox").check();
  await assistant.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    assistant.getByRole("group", { name: "Review screenshot before sending" }),
  ).toBeVisible();
  expect(requests).toBe(0);
  await assistant.getByRole("button", { name: "Cancel" }).click();
  expect(requests).toBe(0);
  await assistant.getByRole("checkbox").check();
  await assistant.getByRole("button", { name: "Send", exact: true }).click();
  await assistant.getByRole("button", { name: "Send screenshot" }).click();
  await expect(assistant.getByTestId("assistant-proposal")).toBeVisible();
  expect(requests).toBe(1);
  expect(sent.screen.data).toMatch(/^data:image\/jpeg;base64,/);
  expect(await page.evaluate(() => window.assistantFixtureEvents)).toEqual([]);
  await assistant.getByRole("button", { name: "Approve and perform" }).click();
  await expect(assistant.getByTestId("assistant-proposal")).toHaveCount(0);
  expect(await page.evaluate(() => window.assistantFixtureEvents)).toEqual([
    ["move", 400, 200],
    ["button", 1, true],
    ["button", 1, false],
  ]);
});

test("ordinary assistant messages never include a screenshot", async ({
  page,
}) => {
  let sent;
  await page.route("**/assistant/chat", async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { content: "Hello!" } });
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const fixture = await import("/src/test/assistant-fixture.jsx");
    fixture.mountAssistantFixture();
  });
  const assistant = page.getByTestId("assistant");
  await assistant.getByLabel("Message the assistant").fill("Hello");
  await assistant.getByRole("button", { name: "Send", exact: true }).click();
  await expect(assistant.getByText("Hello!", { exact: true })).toBeVisible();
  expect(sent.screen).toBeUndefined();
  expect(await page.evaluate(() => window.assistantFixtureEvents)).toEqual([]);
});
