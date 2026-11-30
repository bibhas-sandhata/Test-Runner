import catalog from './promptfoo-catalog.json';

/** Strategies that hold a multi-turn conversation with the target (one test = many calls). */
export const MULTI_TURN_STRATEGIES: readonly string[] = catalog.multiTurnStrategies;

export function isMultiTurnStrategy(strategyId: unknown): boolean {
  if (typeof strategyId !== 'string' || !strategyId) return false;
  return MULTI_TURN_STRATEGIES.some((s) => strategyId === s || strategyId.startsWith(`${s}:`));
}

/** True when a generated test case runs a multi-turn attack. */
export function isMultiTurnTest(test: { metadata?: Record<string, unknown> } | undefined): boolean {
  return isMultiTurnStrategy(test?.metadata?.strategyId);
}
