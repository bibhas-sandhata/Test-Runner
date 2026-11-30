import { createReadStream } from 'fs';
import fs from 'fs/promises';

export interface ResultStats {
  pass: number;
  fail: number;
  error: number;
  total: number;
  /** Mean provider latency over rows that reported one; null when none did. */
  avgLatencyMs: number | null;
}

export interface PaginatedResults {
  results: Record<string, unknown>[];
  totalMatching: number;
  /** Run-wide (unfiltered) stats across every file read, for the results header. */
  stats: ResultStats;
}

export interface ResultFile {
  path: string;
  testIndexOffset: number;
}

interface IndexedLine {
  start: number;
  length: number;
  status: 'pass' | 'fail' | 'error';
}

interface JsonlFileIndex {
  identity: string;
  readOffset: number;
  pending: Buffer;
  pendingOffset: number;
  lines: IndexedLine[];
  counts: { pass: number; fail: number; error: number; total: number };
  latency: { sum: number; count: number };
}

interface SearchFileIndex {
  identity: string;
  indexedLineCount: number;
  matchingLineIndexes: number[];
}

interface SearchIndex {
  files: Map<string, SearchFileIndex>;
}

export interface ShardOutputCounts {
  pass: number;
  fail: number;
  error: number;
  total: number;
}

const fileIndexes = new Map<string, JsonlFileIndex>();
const MAX_CACHED_FILES = 1000;
// Keep only matching line offsets so repeated searches do not retain result payloads.
const searchIndexes = new Map<string, SearchIndex>();
const MAX_CACHED_SEARCH_QUERIES = 4;

// `row.error` is set to the *assertion failure reason text* on a plain failed assertion
// too, not only on real provider/grader errors -- `failureReason` (0=none, 1=ASSERT,
// 2=ERROR) is the unambiguous signal, confirmed by diffing against the real promptfoo CLI's
// own jsonl output for the same config.
// A test case's outcome is PASS or FAIL only. promptfoo's failureReason=2 (the provider or
// grader threw) is reported as a FAIL with that error as the reason -- "error" is reserved
// for execution-level problems (dead shards, failed generation), tracked on shards/runs.
// The 'error' bucket is kept in the counts shape (always 0) for API compatibility.
function resultStatus(row: Record<string, unknown>): 'pass' | 'fail' | 'error' {
  if (row.failureReason === 1 || row.failureReason === 2) return 'fail';
  const gradingResult = row.gradingResult;
  const gradingPass =
    gradingResult && typeof gradingResult === 'object'
      ? (gradingResult as Record<string, unknown>).pass
      : undefined;
  return row.success === true || gradingPass === true ? 'pass' : 'fail';
}

function indexLine(line: Buffer, start: number, index: JsonlFileIndex): void {
  let value: unknown;
  try {
    value = JSON.parse(line.toString('utf-8'));
  } catch {
    return;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;

  const status = resultStatus(value as Record<string, unknown>);
  index.lines.push({ start, length: line.length, status });
  index.counts[status] += 1;
  index.counts.total += 1;
  const latency = (value as Record<string, unknown>).latencyMs;
  if (typeof latency === 'number' && latency > 0) {
    index.latency.sum += latency;
    index.latency.count += 1;
  }
}

async function getFileIndex(filePath: string): Promise<JsonlFileIndex> {
  const stats = await fs.stat(filePath);
  const identity = `${stats.ino}:${stats.birthtimeMs}`;
  let index = fileIndexes.get(filePath);
  if (!index || index.identity !== identity || stats.size < index.readOffset) {
    index = {
      identity,
      readOffset: 0,
      pending: Buffer.alloc(0),
      pendingOffset: 0,
      lines: [],
      counts: { pass: 0, fail: 0, error: 0, total: 0 },
      latency: { sum: 0, count: 0 },
    };
  }

  if (stats.size > index.readOffset) {
    const stream = createReadStream(filePath, { start: index.readOffset, end: stats.size - 1 });
    let pending = index.pending;
    let pendingOffset = index.pendingOffset;
    for await (const chunk of stream) {
      const combined = Buffer.concat([pending, chunk as Buffer]);
      let lineStart = 0;
      for (let cursor = 0; cursor < combined.length; cursor += 1) {
        if (combined[cursor] !== 0x0a) continue;
        indexLine(combined.subarray(lineStart, cursor), pendingOffset + lineStart, index);
        lineStart = cursor + 1;
      }
      pending = combined.subarray(lineStart);
      pendingOffset += lineStart;
    }
    index.pending = pending;
    index.pendingOffset = pendingOffset;
    index.readOffset = stats.size;
  }

  fileIndexes.delete(filePath);
  fileIndexes.set(filePath, index);
  if (fileIndexes.size > MAX_CACHED_FILES) {
    const oldestPath = fileIndexes.keys().next().value;
    if (oldestPath) fileIndexes.delete(oldestPath);
  }
  return index;
}

export async function readShardOutputCounts(filePath: string): Promise<ShardOutputCounts> {
  try {
    const index = await getFileIndex(filePath);
    return { ...index.counts };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      fileIndexes.delete(filePath);
      return { pass: 0, fail: 0, error: 0, total: 0 };
    }
    throw err;
  }
}

export async function readPaginatedResults(
  filePath: string,
  status: string | undefined,
  offset: number,
  limit: number,
  query?: string
): Promise<PaginatedResults> {
  return readPaginatedResultsFromFiles([filePath], status, offset, limit, query);
}

export async function readPaginatedResultsFromFiles(
  filePaths: Array<string | ResultFile>,
  status: string | undefined,
  offset: number,
  limit: number,
  query?: string
): Promise<PaginatedResults> {
  const results: Record<string, unknown>[] = [];
  let totalMatching = 0;
  const normalizedQuery = query?.trim().toLocaleLowerCase() || undefined;
  let searchIndex: SearchIndex | undefined;
  if (normalizedQuery) {
    searchIndex = searchIndexes.get(normalizedQuery) ?? { files: new Map() };
    searchIndexes.delete(normalizedQuery);
    searchIndexes.set(normalizedQuery, searchIndex);
    const requestedPaths = new Set(
      filePaths.map((file) => (typeof file === 'string' ? file : file.path))
    );
    for (const cachedPath of searchIndex.files.keys()) {
      if (!requestedPaths.has(cachedPath)) searchIndex.files.delete(cachedPath);
    }
    if (searchIndexes.size > MAX_CACHED_SEARCH_QUERIES) {
      const oldestQuery = searchIndexes.keys().next().value;
      if (oldestQuery) searchIndexes.delete(oldestQuery);
    }
  }
  const selected: {
    filePath: string;
    line: IndexedLine;
    testIndexOffset?: number;
    order: number;
  }[] = [];

  const totals = { pass: 0, fail: 0, error: 0, total: 0, latencySum: 0, latencyCount: 0 };
  for (const file of filePaths) {
    const filePath = typeof file === 'string' ? file : file.path;
    const testIndexOffset = typeof file === 'string' ? undefined : file.testIndexOffset;
    let index: JsonlFileIndex;
    try {
      index = await getFileIndex(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        fileIndexes.delete(filePath);
        searchIndex?.files.delete(filePath);
        continue;
      }
      throw err;
    }
    totals.pass += index.counts.pass;
    totals.fail += index.counts.fail;
    totals.error += index.counts.error;
    totals.total += index.counts.total;
    totals.latencySum += index.latency.sum;
    totals.latencyCount += index.latency.count;

    let matchingLines = index.lines;
    if (normalizedQuery && searchIndex) {
      let fileSearchIndex = searchIndex.files.get(filePath);
      if (
        !fileSearchIndex ||
        fileSearchIndex.identity !== index.identity ||
        fileSearchIndex.indexedLineCount > index.lines.length
      ) {
        fileSearchIndex = {
          identity: index.identity,
          indexedLineCount: 0,
          matchingLineIndexes: [],
        };
        searchIndex.files.set(filePath, fileSearchIndex);
      }

      if (fileSearchIndex.indexedLineCount < index.lines.length) {
        const handle = await fs.open(filePath, 'r');
        try {
          for (let lineIndex = fileSearchIndex.indexedLineCount; lineIndex < index.lines.length; lineIndex += 1) {
            const line = index.lines[lineIndex];
            if (!line) continue;
            const buffer = Buffer.alloc(line.length);
            await handle.read(buffer, 0, buffer.length, line.start);
            if (
              buffer.toString('utf-8').toLocaleLowerCase().includes(normalizedQuery) &&
              fileSearchIndex.matchingLineIndexes[fileSearchIndex.matchingLineIndexes.length - 1] !== lineIndex
            ) {
              fileSearchIndex.matchingLineIndexes.push(lineIndex);
            }
          }
        } finally {
          await handle.close();
        }
        fileSearchIndex.indexedLineCount = index.lines.length;
      }
      matchingLines = fileSearchIndex.matchingLineIndexes
        .map((lineIndex) => index.lines[lineIndex])
        .filter((line): line is IndexedLine => line !== undefined);
    }

    for (const line of matchingLines) {
      if (['pass', 'fail', 'error'].includes(status ?? '') && line.status !== status) continue;
      if (totalMatching >= offset && selected.length < limit) {
        selected.push({ filePath, line, testIndexOffset, order: selected.length });
      }
      totalMatching += 1;
    }
  }

  const selectedByFile = new Map<string, typeof selected>();
  for (const reference of selected) {
    const group = selectedByFile.get(reference.filePath) ?? [];
    group.push(reference);
    selectedByFile.set(reference.filePath, group);
  }

  for (const [filePath, references] of selectedByFile) {
    const handle = await fs.open(filePath, 'r');
    try {
      for (const reference of references) {
        const buffer = Buffer.alloc(reference.line.length);
        await handle.read(buffer, 0, buffer.length, reference.line.start);
        const result = JSON.parse(buffer.toString('utf-8')) as Record<string, unknown>;
        const testIdx = result.testIdx;
        results[reference.order] =
          reference.testIndexOffset !== undefined && typeof testIdx === 'number'
            ? { ...result, globalTestIdx: reference.testIndexOffset + testIdx }
            : result;
      }
    } finally {
      await handle.close();
    }
  }

  const stats: ResultStats = {
    pass: totals.pass,
    fail: totals.fail,
    error: totals.error,
    total: totals.total,
    avgLatencyMs: totals.latencyCount ? Math.round(totals.latencySum / totals.latencyCount) : null,
  };
  return { results, totalMatching, stats };
}
