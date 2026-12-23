/** Runs `run` once the earlier calls for the same key are done, whether they worked or not. */
export type InTurn = <T>(key: string, run: () => Promise<T>) => Promise<T>;

/** {@link InTurn} for several keys: `run` waits for the earlier calls on every one of them. */
export type InTurnOnAll = <T>(keys: readonly string[], run: () => Promise<T>) => Promise<T>;

/**
 * Turn-taking per key, within this process. A write that sends a whole object back after reading it
 * needs it: two at once would undo each other's change and both report success.
 */
export function createTurns(): InTurn {
  const inTurn = createTurnsOnAll();
  return (key, run) => inTurn([key], run);
}

/**
 * {@link createTurns} for calls that need several keys at once. A call takes its place on all of
 * them before it waits for any, so calls that share a key run in the order they were made, and two
 * can never each hold what the other waits for.
 */
export function createTurnsOnAll(): InTurnOnAll {
  const last = new Map<string, Promise<unknown>>();
  return (keys, run) => {
    const earlier = keys.flatMap((key) => last.get(key) ?? []);
    const turn = Promise.allSettled(earlier).then(run);
    for (const key of keys) last.set(key, turn);
    const done = () => {
      for (const key of keys) if (last.get(key) === turn) last.delete(key);
    };
    turn.then(done, done);
    return turn;
  };
}
