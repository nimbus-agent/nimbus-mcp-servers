import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import {
  childEnvironment,
  detectBunSpawn,
  nimbusSpawn,
  selectSpawnImpl,
  spawnViaBun,
  spawnViaNode,
} from "./nimbus-spawn.ts";

const IMPLS = [
  ["nimbusSpawn (runtime-selected)", nimbusSpawn],
  ["spawnViaBun", spawnViaBun],
  // The suite runs under Bun, so without an explicit case this branch — the one the standalone
  // npx artifact actually uses — would never execute.
  ["spawnViaNode", spawnViaNode],
] as const;

const NUL = String.fromCharCode(0);

describe.each(IMPLS)("%s", (_label, nimbusSpawn) => {
  test("an argument no process can be given resolves as a failure, never rejects", async () => {
    // A NUL byte cannot be passed to a child at all, so the spawn API THROWS on it, where a missing
    // binary fails as an event. Node's spawn threw out of the promise executor, and the promise
    // rejected: the one outcome this contract rules out.
    const r = await nimbusSpawn([process.execPath, "-e", "1", `a${NUL}b`], {});
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("null bytes");
  });

  test("captures stdout and a zero exit", async () => {
    const r = await nimbusSpawn([process.execPath, "-e", "console.log('hi')"], {});
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("hi");
  });

  test("captures stderr and a non-zero exit", async () => {
    const r = await nimbusSpawn(
      [process.execPath, "-e", "console.error('boom'); process.exit(3)"],
      {},
    );
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("boom");
  });

  test("passes env through", async () => {
    const r = await nimbusSpawn(
      [process.execPath, "-e", "console.log(process.env.NIMBUS_TEST_VAL)"],
      { NIMBUS_TEST_VAL: "set" },
    );
    expect(r.stdout.trim()).toBe("set");
  });

  test("an empty command is refused rather than spawned", async () => {
    const r = await nimbusSpawn([], {});
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("empty command");
  });

  test("a command that does not exist resolves with an error, never rejects", async () => {
    const r = await nimbusSpawn(["definitely-not-a-real-binary-xyz"], {});
    expect(r.code).not.toBe(0);
  });

  test("output above 1MB is NOT truncated — the execFile maxBuffer trap", async () => {
    const r = await nimbusSpawn(
      [process.execPath, "-e", "process.stdout.write('x'.repeat(2_000_000))"],
      {},
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toHaveLength(2_000_000);
  });

  test("multi-byte UTF-8 spanning chunk boundaries is not corrupted", async () => {
    // The previous case is pure ASCII and cannot catch per-chunk decoding. This one can: a large
    // run of 3-byte characters guarantees some character straddles a pipe chunk boundary.
    const r = await nimbusSpawn(
      [process.execPath, "-e", "process.stdout.write('豆'.repeat(400_000))"],
      {},
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toHaveLength(400_000);
    // U+FFFD REPLACEMENT CHARACTER is what per-chunk decoding produces at a split boundary.
    expect(r.stdout).not.toContain("�");
  });

  test("the tool's input is empty and closed, so one that reads it is not left waiting", async () => {
    const r = await nimbusSpawn(
      [
        process.execPath,
        "-e",
        "process.stdin.on('data', () => {}).on('end', () => console.log('end of input'))",
      ],
      {},
    );
    expect(r).toEqual({ code: 0, stdout: "end of input\n", stderr: "" });
  }, 10_000);

  test("a tool that ends without reading its input is no failure", async () => {
    const runs = Array.from({ length: 5 }, () =>
      nimbusSpawn([process.execPath, "-e", "process.exit(0)"], {}),
    );
    for (const r of await Promise.all(runs)) expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("a child killed by a signal resolves as a numbered failure, never a null code", async () => {
    // On Linux and macOS `child_process` reports a signalled child's code as null, and only the
    // `?? 1` turns that into the number the contract promises; Bun reports 128 + the signal there.
    // Windows has no signals to deliver, so the kill is a plain exit there and the code is 1.
    const r = await nimbusSpawn(
      [process.execPath, "-e", "process.kill(process.pid, 'SIGKILL')"],
      {},
    );
    expect(r.code).toBeNumber();
    expect(r.code).not.toBe(0);
  });
});

describe("the null device is not opened", () => {
  // "ignore", which is also Bun.spawn's default for stdin, opens NUL on Windows. The gateway runs a
  // connector inside an AppContainer, and on some Windows versions (seen on 10.0.26100, not on
  // 10.0.26300) a process in one may not open it: the spawn failed with EPERM and no tool started.
  test("spawnViaBun asks for three pipes", async () => {
    const spawn = spyOn(Bun, "spawn");
    try {
      await spawnViaBun([process.execPath, "-e", "1"], {});
      expect(spawn.mock.calls[0]?.[1]).toMatchObject({
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } finally {
      spawn.mockRestore();
    }
  });
});

describe("runtime selection", () => {
  test("detects Bun.spawn on a global that has it, and its absence on one that does not", () => {
    // Bun's global is non-writable AND non-configurable, so it cannot be stubbed. Passing the
    // global in is what makes the "absent" side — the one the npx artifact always takes —
    // reachable at all from a suite running under Bun.
    expect(detectBunSpawn({ Bun: { spawn: () => undefined } })).toBe(true);
    expect(detectBunSpawn({})).toBe(false);
    expect(detectBunSpawn({ Bun: {} })).toBe(false);
    expect(detectBunSpawn()).toBe(true); // the real global, under Bun
  });

  test("routes to the Node implementation on a global without Bun.spawn", async () => {
    const impl = selectSpawnImpl({});
    expect(impl).toBe(spawnViaNode);
    const r = await impl([process.execPath, "-e", "console.log('via-node')"], {});
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("via-node");
  });

  test("routes to the Bun implementation on a global that has Bun.spawn", async () => {
    const impl = selectSpawnImpl({ Bun: { spawn: () => undefined } });
    expect(impl).toBe(spawnViaBun);
    const r = await impl([process.execPath, "-e", "console.log('via-bun')"], {});
    expect(r.stdout.trim()).toBe("via-bun");
  });

  test("nimbusSpawn routes through the real global", async () => {
    const r = await nimbusSpawn([process.execPath, "-e", "console.log('via-default')"], {});
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("via-default");
  });
});

/**
 * The real thing, end to end: a `.cmd` on PATH, spawned by name and by path through every
 * implementation, the way `az` and `gcloud` are on Windows. Each hostile argument here was run
 * through the same shim with the refusal removed, and did what its label says — an injected
 * `echo` ran, or the variable's value reached the batch file — so the refusal is what stops it.
 *
 * The benign case runs first for every implementation and name form, and is what keeps the
 * refusals from passing vacuously: it proves this spawn really does reach a batch file, through
 * this PATH, from this runtime. Were the shim never found, every refusal would still "pass".
 */
describe.skipIf(process.platform !== "win32")(
  "a CLI that starts a Windows batch file (skipped off Windows: only there is a spawned program's command line parsed again, by cmd.exe)",
  () => {
    const name = `nimbus-batch-shim-${String(process.pid)}`;
    let dir = "";
    let env: Record<string, string> = {};

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "nimbus-batch-shim-"));
      // The shape of the real az.cmd — the CLI runs inside a parenthesised block — with delayed
      // expansion on, as a batch wrapper may turn it on.
      writeFileSync(
        join(dir, `${name}.cmd`),
        [
          "@echo off",
          "setlocal EnableDelayedExpansion",
          'if exist "%~f0" (',
          "  echo SHIM-RAN:[%*]",
          ")",
          "",
        ].join("\r\n"),
      );
      // Bun resolves a bare name against a variable spelled PATH, and cmd.exe against the first
      // spelling it meets, which on a Windows-launched process is Path: give every spelling the
      // same value, or the two would look in different places.
      const searchPath = `${dir}${delimiter}${process.env["PATH"] ?? ""}`;
      env = { NIMBUS_SHIM_SECRET: "leaked-secret", PATH: searchPath };
      for (const key of Object.keys(process.env)) {
        if (key.toLowerCase() === "path") {
          env[key] = searchPath;
        }
      }
    });

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    const HOSTILE = [
      ["a command separator", "x&echo,NIMBUS-INJECTED"],
      ["a pipe", "x|echo,NIMBUS-INJECTED"],
      ["a quote ending the quoting the runtime added", 'q"&echo NIMBUS-INJECTED&"'],
      ["%-expansion of an environment variable", "%NIMBUS_SHIM_SECRET%"],
      ["%-expansion inside an argument the runtime quotes", "a %NIMBUS_SHIM_SECRET% b"],
      ["!-expansion under delayed expansion", "!NIMBUS_SHIM_SECRET!"],
      ["a parenthesis ending the batch file's block", "rg(prod)"],
      ["an output redirection", "x>NUL"],
      ["an input redirection", "x<NUL"],
      ["a caret escape", "a^b"],
      ["a line break", `x${String.fromCharCode(0x0a)}echo NIMBUS-INJECTED`],
    ] as const;

    for (const [label, impl] of IMPLS) {
      for (const form of ["by name, through PATH", "by path"] as const) {
        const command = (): string => (form === "by path" ? join(dir, `${name}.cmd`) : name);

        test(`${label}, ${form}: an ordinary argument reaches the batch file`, async () => {
          const r = await impl([command(), "webapp", "list", "benign-value"], env);
          const ran = { code: 0, stdout: "SHIM-RAN:[webapp list benign-value]", stderr: "" };
          const got = { code: r.code, stdout: r.stdout.trim(), stderr: r.stderr };
          if (label === "spawnViaNode" && form === "by path" && got.code !== 0) {
            // Node refuses a `.cmd` given by path without a shell (EINVAL), and since Bun 1.4 so
            // does its `node:child_process`; Bun 1.3 started it. Either way it fails closed:
            // nothing ran, and the cause is named.
            expect(got.stdout).toBe("");
            expect(got.stderr).toContain("EINVAL");
          } else {
            expect(got).toEqual(ran);
          }
        });

        test.each(HOSTILE)(
          `${label}, ${form}: refuses %s before cmd.exe sees it`,
          async (_what, value) => {
            const r = await impl([command(), "webapp", value], env);
            expect(r.code).toBe(1);
            expect(r.stderr).toContain(`refused to run ${JSON.stringify(command())}`);
            expect(r.stderr).toContain("Nothing was run.");
            // Nothing started: not the batch file, and so not whatever cmd.exe would have run.
            expect(r.stdout).toBe("");
            expect(r.stderr).not.toContain("NIMBUS-INJECTED");
            expect(r.stderr).not.toContain("leaked-secret");
          },
        );
      }
    }
  },
);

describe.each(IMPLS)("%s, on Windows", (_label, spawnImpl) => {
  // The platform is named Windows for the length of the call, so this holds on every system: a name
  // ending in .cmd is a batch file without a look at the disk, and nothing is started.
  test("a refused command resolves as a failure that says why, and is not started", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    let call: ReturnType<typeof spawnImpl>;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      call = spawnImpl(["nimbus-no-such-shim.cmd", "x&echo"], {});
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    const r = await call;
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toStartWith('refused to run "nimbus-no-such-shim.cmd"');
    expect(r.stderr).toEndWith("Nothing was run.");
  });
});

describe("childEnvironment", () => {
  test("off Windows, merges the two as written, since names are case-sensitive there", () => {
    expect(childEnvironment({ Path: "a", HOME: "/h" }, { PATH: "b" }, "linux")).toEqual({
      Path: "a",
      HOME: "/h",
      PATH: "b",
    });
  });

  test("on Windows, spells the search path PATH, whatever spelling it arrived in", () => {
    expect(childEnvironment({ Path: "a", Foo: "1" }, {}, "win32")).toEqual({ PATH: "a", Foo: "1" });
    expect(childEnvironment({}, { path: "c" }, "win32")).toEqual({ PATH: "c" });
  });

  test("on Windows, an override replaces the base's variable whatever either spells it", () => {
    expect(
      childEnvironment(
        { Path: "a", SystemRoot: "C:/Windows", TEMP: "t" },
        { PATH: "b", SYSTEMROOT: "D:/W" },
        "win32",
      ),
    ).toEqual({ PATH: "b", SYSTEMROOT: "D:/W", TEMP: "t" });
  });

  test.each(["linux", "win32"] as const)(
    "an override whose value is undefined shadows the base on %s",
    (platform) => {
      const env = childEnvironment(
        { KEEP: "1", DROP_ME: "parent" },
        { DROP_ME: undefined },
        platform,
      );
      expect(env["DROP_ME"]).toBeUndefined();
      expect(env["KEEP"]).toBe("1");
    },
  );
});

/**
 * A bare batch-file name, found through a search path spelled `Path`, as a process started from
 * PowerShell, cmd or Explorer spells it. Bun resolves a bare name only through `PATH`, so with
 * `Path` alone `az` and `gcloud` did not start at all. The `PATH` case runs first, so the others
 * cannot pass for a shim that no spelling would find.
 */
describe.skipIf(process.platform !== "win32")(
  "a batch file found through Path (skipped off Windows: only there are variable names case-insensitive)",
  () => {
    const name = `nimbus-path-shim-${String(process.pid)}`;
    let searchPath = "";
    let dir = "";

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "nimbus-path-shim-"));
      writeFileSync(join(dir, `${name}.cmd`), ["@echo off", "echo SHIM-RAN:[%*]", ""].join("\r\n"));
      searchPath = `${dir}${delimiter}${process.env["PATH"] ?? ""}`;
    });

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    for (const [label, impl] of IMPLS) {
      test(`${label}: starts it whichever way the variable is spelled`, async () => {
        for (const key of ["PATH", "Path", "path"]) {
          const r = await impl([name, "ok"], { [key]: searchPath });
          expect({ key, code: r.code, stdout: r.stdout.trim() }).toEqual({
            key,
            code: 0,
            stdout: "SHIM-RAN:[ok]",
          });
        }
      });
    }
  },
);

describe.each([
  ["spawnViaBun", spawnViaBun],
  ["spawnViaNode", spawnViaNode],
] as const)("%s and an undefined override", (_label, spawnImpl) => {
  // kubectl diff runs the program KUBECTL_EXTERNAL_DIFF names; the Kubernetes plan must be able to
  // guarantee that variable is ABSENT from the child even when the owner's shell sets it. Pinned
  // with a real child because it rests on what each runtime does with an `undefined` value:
  // neither passes the variable through, nor the string "undefined".
  test("the variable is absent from the child, though the parent sets it", async () => {
    const name = "NIMBUS_SPAWN_TEST_UNDEF";
    process.env[name] = "from-the-parent";
    try {
      const probe = `process.stdout.write(JSON.stringify([${JSON.stringify(name)} in process.env, process.env[${JSON.stringify(name)}] ?? null]))`;
      const kept = await spawnImpl([process.execPath, "-e", probe], {});
      expect(JSON.parse(kept.stdout)).toEqual([true, "from-the-parent"]);
      const dropped = await spawnImpl([process.execPath, "-e", probe], { [name]: undefined });
      expect(JSON.parse(dropped.stdout)).toEqual([false, null]);
    } finally {
      delete process.env[name];
    }
  });
});
