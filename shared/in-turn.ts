/** Runs `run` once the earlier calls for the same key are done, whether they worked or not. */
export type InTurn = <T>(key: string, run: () => Promise<T>) => Promise<T>;

/**
 * Turn-taking per key, within this process. A write that sends a whole object back after reading it
 * needs it: two at once would undo each other's change and both report success.
 */
export function createTurns(): InTurn {
  const last = new Map<string, Promise<unknown>>();
  return (key, run) => {
    const turn = (last.get(key) ?? Promise.resolve()).then(run, run);
    last.set(key, turn);
    const done = () => {
      if (last.get(key) === turn) last.delete(key);
    };
    turn.then(done, done);
    return turn;
  };
}
