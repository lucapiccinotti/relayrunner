/**
 * Jobs that failed on a repo's default branch, for the chats that ask for them (chat-channels.ts).
 * Every 15 minutes, each such chat gets one message with the jobs that failed since its last one.
 * Nothing is read for a workspace whose chats don't ask. A message that doesn't arrive is tried
 * again next time, with the jobs of the last hour at most.
 */
import { sql } from "drizzle-orm";
import { type Db, schema } from "../db/index.ts";
import type { Env } from "../env.ts";
import { FAILED, finishedIn, PICK } from "../reports/job-sql.ts";
import { HOUR_MS } from "../time.ts";
import { type ChatChannel, chatChannels, sendToChannel } from "./chat-channels.ts";

const LISTED = 5;
const MOST = 100;
// A `completed` webhook can take this long to be stored.
const LATE_MS = 2 * 60_000;

const table = schema.chatChannel;
const timing = schema.jobTiming;
const run = schema.workflowRun;

type FailedJob = {
  id: number;
  runId: number;
  repository: string;
  workflow: string | null;
  name: string;
  branch: string;
};

export async function postFailedJobs(env: Env, db: Db, at: Date) {
  const asking = await chatChannels(db, sql`${table.alerts} like '%"failed-jobs"%'`);
  await Promise.all(asking.map((row) => postTo(env, db, row, at.getTime())));
}

async function postTo(env: Env, db: Db, row: ChatChannel, now: number) {
  const to = now - LATE_MS;
  const from = Math.max((row.failedJobsTo ?? row.createdAt).getTime(), to - HOUR_MS);
  if (from >= to) return;
  // A pull request's branch can have the default branch's name, on a fork.
  const jobs = await db.all<FailedJob>(sql`
    select ${timing.id} as id, ${timing.runId} as "runId",
      ${timing.repositoryFullName} as repository, ${timing.workflowName} as workflow,
      ${timing.name} as name, ${run.headBranch} as branch
    from ${timing}
    join ${run} on ${run.id} = ${timing.runId} and ${run.runAttempt} = ${timing.runAttempt}
      and ${run.installationId} = ${timing.installationId}
    where ${finishedIn(row.workspaceId, { from, to })} and ${FAILED} and not ${PICK}
      and ${run.headBranch} = ${run.defaultBranch}
      and ${run.event} not in ('pull_request', 'pull_request_target')
    order by ${timing.completedAt}, ${timing.id}
    limit ${MOST}`);
  if (jobs.length) {
    const [workspace] = await db
      .select({ name: schema.workspace.name })
      .from(schema.workspace)
      .where(sql`${schema.workspace.id} = ${row.workspaceId}`);
    const sent = await sendToChannel(env, db, row, failedJobsText(workspace?.name ?? "", jobs));
    if (!sent.ok) return;
  }
  await db
    .update(table)
    .set({ failedJobsTo: new Date(to) })
    .where(sql`${table.id} = ${row.id}`);
}

function failedJobsText(workspace: string, jobs: FailedJob[]) {
  const n =
    jobs.length === MOST
      ? `${MOST} or more jobs`
      : jobs.length === 1
        ? "1 job"
        : `${jobs.length} jobs`;
  const more = jobs.length - LISTED;
  return [
    `[${workspace}] ${n} failed on the default branch`,
    ...jobs
      .slice(0, LISTED)
      .map(
        (job) =>
          `${job.repository} (${job.branch}): ${job.workflow ? `${job.workflow} / ` : ""}${job.name}\nhttps://github.com/${job.repository}/actions/runs/${job.runId}/job/${job.id}`,
      ),
    ...(more > 0 ? [`and ${more} more`] : []),
  ].join("\n\n");
}
