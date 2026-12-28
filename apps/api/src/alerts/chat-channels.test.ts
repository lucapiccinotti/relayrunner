import type { ChatAlert } from "@relayrunner/email/catalog";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createDb, type Db, schema } from "../db/index.ts";
import type { Env } from "../env.ts";
import type { WorkspaceAlert } from "../operator/health-issues.ts";
import * as testing from "../testing.ts";
import type { ChatChannelView } from "./chat-channels.ts";
import { postToChat } from "./chat-send.ts";
import { postFailedJobs } from "./failed-jobs.ts";
import { sendWorkspaceAlerts } from "./workspace-alerts.ts";

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const TOKEN = `123456789:${"a".repeat(35)}`;
const SLACK = "https://hooks.slack.com/services/T0/B0/secretabcd";
const telegram = { kind: "telegram", token: TOKEN, chat: "-1001234567890" };

let env: Env;
let db: Db;
let cookie: string;
let workspace: { id: string; installationId: number };
let posts: { url: string; body: Record<string, any> }[];
/** What the chats answer. */
let answer: () => Response;
const email = vi.fn(async (_message: { to: string; subject: string; text: string }) => ({
  messageId: "m",
}));

beforeEach(async () => {
  env = await testing.createTestEnv({ env: { PROVIDER_TOKEN_KEY: { get: async () => KEY } } });
  env = { ...env, EMAIL: { send: email } as unknown as SendEmail };
  db = createDb(env.DB);
  ({ cookie } = await testing.signIn(env));
  workspace = (await testing.createWorkspace(env, cookie, "Acme", "acme")).workspace;
  email.mockClear();
  posts = [];
  answer = () => new Response("{}");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    posts.push({ url, body: JSON.parse(String(init.body)) });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

const add = (target: unknown, alerts: ChatAlert[], as = cookie) =>
  testing.call(env, "/chat-channels", as, { target, alerts });
async function added(target: unknown, alerts: ChatAlert[]) {
  const channel = (await (await add(target, alerts)).json()) as ChatChannelView;
  posts.length = 0;
  return channel;
}
const list = async (as = cookie) =>
  (
    (await (await testing.call(env, "/chat-channels", as)).json()) as {
      channels: ChatChannelView[];
    }
  ).channels;

describe("adding a chat", () => {
  test("posts to it first, and never gives the secret back", async () => {
    const response = await add(telegram, ["failed-jobs", "long-wait"]);
    expect(response.status).toBe(200);
    expect(posts).toMatchObject([
      {
        url: `https://api.telegram.org/bot${TOKEN}/sendMessage`,
        body: { chat_id: "-1001234567890", text: "Acme's RelayRunner alerts will show up here." },
      },
    ]);
    const [channel] = await list();
    expect(channel).toMatchObject({
      kind: "telegram",
      hint: "-1001234567890",
      alerts: ["long-wait", "failed-jobs"],
      error: null,
    });
    expect(JSON.stringify([await response.json(), channel])).not.toContain(TOKEN);
    const [row] = await db.select().from(schema.chatChannel);
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    const activity = await testing.call(env, "/activity?filter=settings", cookie);
    expect(await activity.json()).toMatchObject({
      items: [{ type: "settings.chat_channel", data: { chat: "telegram", change: "added" } }],
    });
  });

  test("one that doesn't take the message isn't saved", async () => {
    answer = () =>
      Response.json({ ok: false, description: "Bad Request: chat not found" }, { status: 400 });
    const response = await add(telegram, ["long-wait"]);
    expect(await response.json()).toMatchObject({
      error: {
        code: "CHAT_CHANNEL_REFUSED",
        message: "Telegram said: Bad Request: chat not found",
      },
    });
    expect(await list()).toEqual([]);
  });

  test.each([
    { kind: "slack", url: "https://example.com/services/T0/B0/abc" },
    { kind: "slack", url: "https://hooks.slack.com.example.com/services/T0/B0/abc" },
    { kind: "slack", url: "http://hooks.slack.com/services/T0/B0/abc" },
    { kind: "slack", url: "https://hooks.slack.com:8443/services/T0/B0/abc" },
    { kind: "discord", url: "https://discord.com/api/users/@me" },
    { kind: "telegram", token: "123/../x", chat: "1" },
    { kind: "telegram", token: TOKEN, chat: "not a chat" },
  ])("refuses $kind $url$chat without calling it", async (target) => {
    const response = await add(target, ["long-wait"]);
    expect(await response.json()).toMatchObject({ error: { code: "CHAT_CHANNEL_INVALID" } });
    expect(posts).toEqual([]);
  });

  test("stops at five", async () => {
    for (let n = 0; n < 5; n++) await add(telegram, ["long-wait"]);
    expect((await add(telegram, ["long-wait"])).status).toBe(409);
  });
});

test("members can look, and only the workspace's owners and admins can change its chats", async () => {
  const { id } = await added(telegram, ["long-wait"]);
  const member = await testing.joinWorkspace(env, workspace.id, "member");
  expect(await list(member.cookie)).toHaveLength(1);
  expect((await add(telegram, ["long-wait"], member.cookie)).status).toBe(403);

  const other = await testing.signIn(env);
  await testing.createWorkspace(env, other.cookie, "Other", "other");
  expect(await list(other.cookie)).toEqual([]);
  for (const [path, body, method] of [
    [`/chat-channels/${id}`, { alerts: ["failed-jobs"] }, "PUT"],
    [`/chat-channels/${id}/test`, {}, "POST"],
    [`/chat-channels/${id}`, undefined, "DELETE"],
  ] as const)
    expect((await testing.call(env, path, other.cookie, body, method)).status).toBe(404);
  expect(posts).toEqual([]);
  expect((await list())[0]!.alerts).toEqual(["long-wait"]);

  expect(
    (await testing.call(env, `/chat-channels/${id}`, cookie, undefined, "DELETE")).status,
  ).toBe(200);
  expect(await list()).toEqual([]);
});

describe("alerts", () => {
  const alert = (
    problem: WorkspaceAlert["problem"],
    reminder: WorkspaceAlert["reminder"] = false,
  ): WorkspaceAlert => ({ workspaceId: workspace.id, problem, reminder, since: new Date() });
  const offline = () =>
    alert({
      kind: "runner-offline",
      machine: "build-mac",
      machineId: "m1",
      since: new Date(),
    });
  const removed = () =>
    alert({ kind: "runner-removed", machine: "build-01", machineId: "m2" }, true);

  test("go to each chat in one message, with only the kinds it asked for", async () => {
    await added(telegram, ["runner-offline", "runner-problem"]);
    await added({ kind: "slack", url: SLACK }, ["runner-problem"]);
    await added({ kind: "slack", url: SLACK }, ["long-wait"]);
    await sendWorkspaceAlerts(env, db, [offline(), removed()]);
    expect(posts).toHaveLength(2);
    const text = posts.find((post) => post.body.chat_id)!.body.text as string;
    expect(text).toContain("[Acme] build-mac is offline\n");
    expect(text).toContain("[Acme] Reminder: build-01 was removed on GitHub\n");
    expect(text).toContain("workspace=acme");
    const slack = posts.find((post) => post.url === SLACK)!.body.text as string;
    expect(slack).not.toContain("build-mac");
    expect(email).toHaveBeenCalledTimes(2);
  });

  test("still go out by email when a chat fails, and the chat says why", async () => {
    await added(telegram, ["runner-offline"]);
    answer = () => {
      throw new Error(`fetch failed: https://api.telegram.org/bot${TOKEN}/sendMessage`);
    };
    await sendWorkspaceAlerts(env, db, [offline()]);
    expect(email).toHaveBeenCalledTimes(1);
    expect((await list())[0]!.error).toBe("Couldn't reach Telegram.");
    answer = () => new Response("{}");
    await sendWorkspaceAlerts(env, db, [offline()]);
    expect((await list())[0]!.error).toBeNull();
  });

  test("still go out by email before the table's migration", async () => {
    await env.DB.prepare("drop table chat_channel").run();
    await sendWorkspaceAlerts(env, db, [offline()]);
    expect(email).toHaveBeenCalledTimes(1);
    expect(await list()).toEqual([]);
  });
});

describe("failed jobs", () => {
  const MIN = 60_000;
  const start = Date.now();
  let ids = 5_000_000;
  async function job(
    minute: number,
    options: { conclusion?: string; branch?: string; event?: string } = {},
  ) {
    const id = (ids += 1);
    const run = {
      installationId: workspace.installationId,
      repositoryId: 1,
      repositoryFullName: "acme/api",
      workflowName: "CI",
      runAttempt: 1,
      createdAt: new Date(start),
      updatedAt: new Date(start),
    };
    await db.insert(schema.workflowRun).values({
      ...run,
      id,
      event: options.event ?? "push",
      status: "completed",
      headSha: "abc",
      githubUpdatedAt: new Date(start),
      headBranch: options.branch ?? "main",
      defaultBranch: "main",
    });
    await db.insert(schema.jobTiming).values({
      ...run,
      id,
      runId: id,
      name: `job-${id}`,
      labels: ["ubuntu-latest"],
      runnerName: "r",
      conclusion: options.conclusion ?? "failure",
      startedAt: new Date(start),
      completedAt: new Date(start + minute * MIN),
    });
    return id;
  }
  const sweep = (minute: number) => postFailedJobs(env, db, new Date(start + minute * MIN));

  test("are posted once, from the default branch only", async () => {
    await added(telegram, ["failed-jobs"]);
    const failed = await job(5);
    const timedOut = await job(6, { conclusion: "timed_out" });
    await job(5, { conclusion: "success" });
    await job(5, { conclusion: "cancelled" });
    await job(5, { branch: "feat/cart" });
    // A fork's main, in a pull request.
    await job(5, { event: "pull_request" });
    await sweep(15);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body.text).toBe(
      [
        "[Acme] 2 jobs failed on the default branch",
        `acme/api (main): CI / job-${failed}\nhttps://github.com/acme/api/actions/runs/${failed}/job/${failed}`,
        `acme/api (main): CI / job-${timedOut}\nhttps://github.com/acme/api/actions/runs/${timedOut}/job/${timedOut}`,
      ].join("\n\n"),
    );
    await sweep(30);
    expect(posts).toHaveLength(1);
  });

  test("are tried again after a message that didn't arrive", async () => {
    await added(telegram, ["failed-jobs"]);
    await job(5);
    answer = () => new Response("{}", { status: 500 });
    await sweep(15);
    answer = () => new Response("{}");
    await sweep(30);
    expect(posts).toHaveLength(2);
    await sweep(45);
    expect(posts).toHaveLength(2);
  });

  test("lists five and counts the rest", async () => {
    await added(telegram, ["failed-jobs"]);
    for (let n = 0; n < 7; n++) await job(5);
    await sweep(15);
    expect(posts[0]!.body.text).toContain("7 jobs failed");
    expect(posts[0]!.body.text).toMatch(/and 2 more$/);
  });

  test("aren't posted to a chat that didn't ask, and start when it does", async () => {
    const { id } = await added(telegram, ["long-wait"]);
    await job(5);
    await sweep(15);
    expect(posts).toEqual([]);
    await db
      .update(schema.chatChannel)
      .set({ failedJobsTo: new Date(0) })
      .where(eq(schema.chatChannel.id, id));
    await testing.call(env, `/chat-channels/${id}`, cookie, { alerts: ["failed-jobs"] }, "PUT");
    const [row] = await db.select().from(schema.chatChannel);
    expect(row!.failedJobsTo!.getTime()).toBeGreaterThanOrEqual(start);
  });
});

test("names in an alert can't ping a channel or run past the chat's limit", async () => {
  const text = `<!channel> & @everyone ${"x".repeat(5_000)}`;
  await postToChat({ kind: "slack", url: SLACK }, text);
  await postToChat({ kind: "discord", url: "https://discord.com/api/webhooks/1/abc" }, text);
  expect(posts[0]!.body.text).toMatch(/^&lt;!channel&gt; &amp; @everyone/);
  expect(posts[1]!.body.allowed_mentions).toEqual({ parse: [] });
  expect(posts[1]!.body.content.length).toBeLessThanOrEqual(2_000);
});
