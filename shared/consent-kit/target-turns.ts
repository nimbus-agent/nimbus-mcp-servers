/** Turn-taking of approved writes: one at a time on each target they name. */

import { createTurns } from "../in-turn.ts";

export interface Target {
  readonly kind: string;
  readonly value: string;
}

/** Runs `run` once every earlier write on any of `targets` is done, whether it worked or not. */
export type TargetTurns = <T>(targets: readonly Target[], run: () => Promise<T>) => Promise<T>;

/**
 * One per registrar, so every write tool of a connector shares it: a pre-state recorded by one tool
 * is only true while no other tool changes the same target.
 */
export function createTargetTurns(): TargetTurns {
  const inTurn = createTurns();
  return (targets, run) => {
    // Lower case, since many services ignore it in a name: at worst a write waits that need not.
    // Each target once, or a write would wait for itself; and in one order for every write, or two
    // that share targets could each hold what the other waits for.
    const keys = [
      ...new Set(targets.map((t) => JSON.stringify([t.kind, t.value]).toLowerCase())),
    ].sort((a, b) => (a < b ? -1 : 1));
    return keys.reduceRight<typeof run>((inner, key) => () => inTurn(key, inner), run)();
  };
}
