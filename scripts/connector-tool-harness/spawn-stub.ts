/** `Bun.spawn` answered from a script, with every command recorded. */

/** One CLI invocation the spawn stub saw. */
export interface RecordedSpawn {
  readonly command: readonly string[];
  readonly env: Record<string, string | undefined>;
}

export interface SpawnStub {
  readonly calls: RecordedSpawn[];
  restore(): void;
}

/**
 * Replace `Bun.spawn` with a recording stub that answers every invocation with
 * `stdout` and `exitCode`.
 *
 * The CLI-backed connectors (aws, gcloud, kubectl, terraform, bq, obsidian's
 * vault walk aside) reach the outside world through `shared/nimbus-spawn.ts`,
 * which resolves the implementation at CALL time precisely so this stub works.
 * Without it a contract test that calls their tools runs the real binaries: an
 * observed two seconds per connector, and a genuine subprocess on the machine
 * running the suite.
 *
 * `onSpawn` runs with the command at the moment of the spawn, which is when a
 * real CLI reads its input files and writes its output files, so a test can
 * check or play that side of the exchange while the connector waits on it.
 */
export function stubSpawn(
  reply: {
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    onSpawn?: (command: readonly string[]) => void;
  } = {},
): SpawnStub {
  return stubSpawnScript((command) => {
    reply.onSpawn?.(command);
    return reply;
  });
}

/** What one scripted CLI invocation answers. */
export interface ScriptedReply {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

/**
 * {@link stubSpawn}, answering each invocation with what `script` returns for it, for a tool that
 * runs several commands and branches on their answers (a CloudFormation change set is described
 * until it settles; `kubectl diff` exits 1 for "differences"). `script` runs at the moment of the
 * spawn, with the command and the child's environment, so it can also read the files the command
 * names before the tool removes them.
 */
export function stubSpawnScript(
  script: (command: readonly string[], env: Record<string, string | undefined>) => ScriptedReply,
): SpawnStub {
  const original = Bun.spawn;
  const calls: RecordedSpawn[] = [];
  const fake = (
    command: readonly string[],
    options?: { env?: Record<string, string | undefined> },
  ): unknown => {
    const env = options?.env ?? {};
    calls.push({ command: [...command], env });
    const reply = script(command, env);
    return {
      exited: Promise.resolve(reply.exitCode ?? 0),
      stdin: { end: () => 0 },
      stdout: new Blob([reply.stdout ?? "{}"]),
      stderr: new Blob([reply.stderr ?? ""]),
    };
  };
  (Bun as { spawn: unknown }).spawn = fake;
  return {
    calls,
    restore(): void {
      (Bun as { spawn: unknown }).spawn = original;
    },
  };
}
