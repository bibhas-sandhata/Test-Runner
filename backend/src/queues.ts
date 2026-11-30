import IORedis from 'ioredis';
import { Queue } from 'bullmq';

// Queue names kept from the previous orchestrator so in-flight jobs and the admin UI's
// labels keep matching.
export const GENERATE_QUEUE = 'redteam-generate';
export const SHARD_QUEUE = 'promptfoo-shards';
/** Multi-turn attacks (crescendo, GOAT, hydra...) run on their own queue so their long
 * conversations never hold up the fast single-turn tests. */
export const MULTITURN_QUEUE = 'promptfoo-shards-multiturn';

export interface Queues {
  connection: IORedis;
  generate: Queue;
  shards: Queue;
  multiturn: Queue;
  close(): Promise<void>;
}

export function createQueues(redisUrl: string): Queues {
  const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });
  const generate = new Queue(GENERATE_QUEUE, { connection });
  const shards = new Queue(SHARD_QUEUE, { connection });
  const multiturn = new Queue(MULTITURN_QUEUE, { connection });
  return {
    connection,
    generate,
    shards,
    multiturn,
    async close() {
      await Promise.all([generate.close(), shards.close(), multiturn.close()]);
      await connection.quit();
    },
  };
}

export type ShardKind = 'single' | 'multiturn';

export function shardQueueFor(queues: Queues, kind: ShardKind | string | null | undefined): Queue {
  return kind === 'multiturn' ? queues.multiturn : queues.shards;
}
