/** Turn-taking of approved writes: one at a time on each target they name. */

import { createTurnsOnAll } from "../in-turn.ts";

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
  const inTurn = createTurnsOnAll();
  // Lower case, since many services ignore it in a name: at worst a write waits that need not.
  return (targets, run) =>
    inTurn(
      targets.map((t) => JSON.stringify([t.kind, t.value]).toLowerCase()),
      run,
    );
}
