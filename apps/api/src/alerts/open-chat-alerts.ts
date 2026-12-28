/**
 * What each chat was told that isn't over yet. It's kept per chat, so only a chat that heard about a
 * problem hears that it's over (resolved.ts).
 */
import type { ChatAlert } from "@relayrunner/email/catalog";
import { sql } from "drizzle-orm";
import { type Db, isMissingTable, schema } from "../db/index.ts";
import { log } from "../log.ts";

const table = schema.chatOpenAlert;

/** A problem a chat was told about, by its health issues. */
export type OpenAlert = { issueKeys: string[]; title: string; since: Date };

/**
 * Notes the alerts a chat just got, a reminder in place of what it reminds of. Never throws: they were
 * sent, and without the note the chat only misses that they're over.
 */
export async function rememberAlerts(
  db: Db,
  channelId: string,
  items: { alert: ChatAlert; open: OpenAlert }[],
) {
  try {
    await db
      .insert(table)
      .values(items.map(({ alert, open }) => ({ channelId, alert, ...open })))
      .onConflictDoUpdate({
        target: [table.channelId, table.issueKeys],
        set: { title: sql`excluded.title` },
      });
  } catch (error) {
    // Before the table's migration.
    if (isMissingTable(error)) return;
    log.error("chat.failed", "couldn't note the alerts a chat got", { channelId, error });
  }
}
