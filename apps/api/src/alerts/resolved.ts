/**
 * Tells a workspace's chats that a problem they heard about is over, such as a runner that's back
 * online. Email stays quiet about it. A problem counts as over once it has stayed clear for
 * CLEAR_MS, so a runner that drops in and out doesn't fill a chat. Runs with the 15-minute cron,
 * after its checks.
 */
import { and, eq, inArray } from "drizzle-orm";
import { type Db, isMissingTable, schema } from "../db/index.ts";
import { valuesOf } from "../db/values.ts";
import type { Env } from "../env.ts";
import { fixedAfter, type HealthIssueKind, lastedFor } from "../operator/health-issues.ts";
import { type ChatChannel, sendToChannel } from "./chat-channels.ts";
import { rememberAlerts } from "./open-chat-alerts.ts";

const CLEAR_MS = 30 * 60_000;

const table = schema.chatOpenAlert;
const issue = schema.healthIssue;

type Row = typeof table.$inferSelect;

export async function postResolved(env: Env, db: Db, now = new Date()) {
  const open = await openAlerts(db);
  if (!open.length) return;
  const issues = new Map(
    (
      await db
        .select({ key: issue.key, kind: issue.kind, clearedAt: issue.clearedAt })
        .from(issue)
        .where(inArray(issue.key, valuesOf([...new Set(open.flatMap(({ row }) => row.issueKeys))])))
    ).map((row) => [row.key, row]),
  );
  /** When the issue ended, or null while it's open or only just cleared. One that's gone was over. */
  const ended = (key: string) => {
    const found = issues.get(key);
    if (!found) return now;
    const wait = fixedAfter(found.kind as HealthIssueKind) ?? CLEAR_MS;
    return found.clearedAt && now.getTime() - found.clearedAt.getTime() >= wait
      ? found.clearedAt
      : null;
  };
  const over = open.flatMap((each) => {
    const ends = each.row.issueKeys.map(ended);
    if (ends.includes(null)) return [];
    return [{ ...each, until: new Date(Math.max(...ends.map((end) => end!.getTime()))) }];
  });
  await Promise.all(
    [...Map.groupBy(over, ({ channel }) => channel.id).values()].map((group) =>
      tell(env, db, group),
    ),
  );
}

async function openAlerts(db: Db) {
  const channel = schema.chatChannel;
  try {
    return await db
      .select({ row: table, channel, workspace: schema.workspace.name })
      .from(table)
      .innerJoin(channel, eq(channel.id, table.channelId))
      .innerJoin(schema.workspace, eq(schema.workspace.id, channel.workspaceId))
      .orderBy(table.since);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

/** Tells one chat what's over. Forgotten first, so two sweeps or a failed write can't tell it twice. */
async function tell(
  env: Env,
  db: Db,
  group: { row: Row; channel: ChatChannel; workspace: string; until: Date }[],
) {
  const { channel, workspace } = group[0]!;
  const forgotten = await db
    .delete(table)
    .where(
      and(
        eq(table.channelId, channel.id),
        inArray(table.issueKeys, valuesOf(group.map(({ row }) => JSON.stringify(row.issueKeys)))),
      ),
    )
    .returning();
  const mine = new Set(forgotten.map((row) => row.issueKeys.join()));
  // A paused chat, or one that no longer takes these alerts, hears nothing.
  const wanted = group.filter(
    ({ row }) =>
      mine.has(row.issueKeys.join()) && !channel.pausedAt && channel.alerts.includes(row.alert),
  );
  if (!wanted.length) return;
  const lines = wanted.map(
    ({ row, until }) =>
      `[${workspace}] Resolved after ${lastedFor(row.since, until)}: ${row.title}`,
  );
  const sent = await sendToChannel(env, db, channel, [...new Set(lines)].join("\n\n"), {
    type: "resolved",
    workspace,
    alerts: wanted.map(({ row }) => ({ kind: row.alert, title: row.title })),
  });
  if (!sent.ok)
    await rememberAlerts(
      db,
      channel.id,
      wanted.map(({ row }) => ({ alert: row.alert, open: row })),
    );
}
