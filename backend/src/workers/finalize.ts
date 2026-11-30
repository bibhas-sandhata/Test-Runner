import { createWriteStream } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import type { Pool } from 'pg';

/** Concatenates shard outputs into merged.jsonl and writes summary.json; returns its path. */
async function mergeShardOutputs(pool: Pool, runDir: string, runId: string): Promise<string> {
  const { rows } = await pool.query(
    `SELECT output_path, pass_count, fail_count, error_count, status
     FROM shard_jobs WHERE run_id=$1 ORDER BY shard_index ASC`,
    [runId]
  );

  const mergedPath = path.join(runDir, 'merged.jsonl');
  const out = createWriteStream(mergedPath);
  let pass = 0;
  let fail = 0;
  let error = 0;
  for (const row of rows) {
    pass += row.pass_count ?? 0;
    fail += row.fail_count ?? 0;
    error += row.error_count ?? 0;
    if (!row.output_path) continue;
    let content: string;
    try {
      content = await fs.readFile(row.output_path, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    if (content) out.write(content.endsWith('\n') ? content : `${content}\n`);
  }
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));

  const graded = pass + fail + error;
  const summary = {
    runId,
    totalShards: rows.length,
    deadShards: rows.filter((r) => r.status === 'dead').length,
    pass,
    fail,
    error,
    passRate: graded > 0 ? pass / graded : null,
    mergedResultsPath: mergedPath,
  };
  const summaryPath = path.join(runDir, 'summary.json');
  await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2));
  return summaryPath;
}

export async function maybeFinalizeRun(pool: Pool, runDir: string, runId: string): Promise<void> {
  const { rows } = await pool.query(`SELECT status FROM shard_jobs WHERE run_id=$1`, [runId]);
  if (rows.length === 0) return;
  if (!rows.every((r) => r.status === 'done' || r.status === 'dead' || r.status === 'cancelled')) return;

  // Optimistic claim: only one worker aggregates, and a cancelled run is left alone.
  const claim = await pool.query(`UPDATE runs SET status='aggregating' WHERE id=$1 AND status='running' RETURNING id`, [runId]);
  if (claim.rowCount === 0) return;

  const hasDead = rows.some((r) => r.status === 'dead');
  try {
    const reportPath = await mergeShardOutputs(pool, runDir, runId);
    await pool.query(`UPDATE runs SET status=$2, completed_at=now(), report_path=$3 WHERE id=$1`, [
      runId,
      hasDead ? 'complete_with_failures' : 'complete',
      reportPath,
    ]);
  } catch (err) {
    console.error(`aggregation failed for run ${runId}:`, err);
    await pool.query(`UPDATE runs SET status='failed', error=$2, completed_at=now() WHERE id=$1`, [
      runId,
      `aggregation failed: ${(err as Error).message}`,
    ]);
  }
}
