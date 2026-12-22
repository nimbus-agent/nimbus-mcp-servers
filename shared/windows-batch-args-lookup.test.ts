/** `mayRunAsBatchFile` held against the lookup Bun itself does. */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { mayRunAsBatchFile } from "./windows-batch-args.ts";

/**
 * The lookup modelled above, against the real one. Each layout puts harmless stand-ins in a fresh
 * temp dir — a copy of hostname.exe, and batch files that echo their own name — and starts the
 * program through `Bun.spawn` and through `node:child_process`, which Bun builds on it, with one
 * argument: `x&echo,CMD-PARSED`. Only cmd.exe parsing the command line runs that `echo`, and that
 * parse is exactly what `mayRunAsBatchFile` predicts. So each layout pins what Bun does — a change
 * in a later Bun fails here rather than going unnoticed — and what the model says of it.
 *
 * The model may say yes where Bun starts no batch file: those are its deliberate margins, each
 * named below. It must never say no where one ran. And the layouts in which a batch file runs are
 * what keep this from passing vacuously: were batch files never started here, they would fail.
 */
describe.skipIf(process.platform !== "win32")(
  "mayRunAsBatchFile against Bun's own lookup (skipped off Windows: only there does a spawn start a batch file through cmd.exe)",
  () => {
    const HOSTNAME = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "hostname.exe");
    const MARK = "CMD-PARSED";
    const ARGUMENT = `x&echo,${MARK}`;

    interface Layout {
      readonly name: string;
      /** Files under the layout's directory: an `.exe` is a copy of hostname.exe, the rest echo. */
      readonly files: readonly string[];
      /** Directories to create, some named like the program. */
      readonly dirs?: readonly string[];
      /** The program, given the layout's directory: a bare name, or a path in it. */
      readonly program: (dir: string) => string;
      readonly env: (dir: string) => Record<string, string>;
      /** The spawn's working directory, under the layout's directory. */
      readonly cwd?: string;
      /** Whether Bun starts a batch file: measured, and pinned. */
      readonly bunStartsBatch: boolean;
      /** Whether `node:child_process` starts it, when that differs (Bun 1.4 refuses a .cmd path). */
      readonly childProcessStartsBatch?: boolean;
      /** What `mayRunAsBatchFile` says. */
      readonly predicted: boolean;
    }

    const at = (dir: string, ...parts: string[]): string => join(dir, ...parts);
    const bare = (): string => "ordx";

    const LAYOUTS: readonly Layout[] = [
      {
        name: "an .exe found first on PATH, a .cmd after it: the .exe runs",
        files: ["first/ordx.exe", "second/ordx.cmd"],
        program: bare,
        env: (d) => ({ PATH: `${at(d, "first")};${at(d, "second")}` }),
        bunStartsBatch: false,
        predicted: false,
      },
      {
        name: "a .cmd found first on PATH, an .exe after it: the .cmd runs",
        files: ["first/ordx.cmd", "second/ordx.exe"],
        program: bare,
        env: (d) => ({ PATH: `${at(d, "first")};${at(d, "second")}` }),
        bunStartsBatch: true,
        predicted: true,
      },
      {
        name: "a .bat alone",
        files: ["first/ordx.bat"],
        program: bare,
        env: (d) => ({ PATH: at(d, "first") }),
        bunStartsBatch: true,
        predicted: true,
      },
      {
        name: "a .cmd beside a .bat",
        files: ["first/ordx.cmd", "first/ordx.bat"],
        program: bare,
        env: (d) => ({ PATH: at(d, "first") }),
        bunStartsBatch: true,
        predicted: true,
      },
      {
        // Bun 1.4 searches the working directory unless the environment of THIS process sets
        // NoDefaultCurrentDirectoryInExePath (a developer machine may; a CI runner does not), so
        // the pin follows it. The model says yes either way.
        name: "a .cmd only in the current directory: Bun 1.4 runs it unless the process sets NoDefaultCurrentDirectoryInExePath",
        files: ["work/ordx.cmd"],
        dirs: ["empty"],
        program: bare,
        env: (d) => ({ PATH: at(d, "empty") }),
        cwd: "work",
        bunStartsBatch: process.env["NoDefaultCurrentDirectoryInExePath"] === undefined,
        predicted: true,
      },
      {
        name: "a name ending in .com, looked up like any other",
        files: ["first/ordx.com.cmd"],
        program: () => "ordx.com",
        env: (d) => ({ PATH: at(d, "first") }),
        bunStartsBatch: false,
        predicted: true,
      },
      {
        name: "a directory named like the program is passed over",
        files: ["second/ordx.cmd"],
        dirs: ["first/ordx.exe"],
        program: bare,
        env: (d) => ({ PATH: `${at(d, "first")};${at(d, "second")}` }),
        bunStartsBatch: true,
        predicted: true,
      },
      {
        name: "a path written with a backslash and no extension",
        files: ["first/ordx.cmd"],
        dirs: ["empty"],
        program: (d) => at(d, "first", "ordx"),
        env: (d) => ({ PATH: at(d, "empty") }),
        bunStartsBatch: true,
        predicted: true,
      },
      {
        name: "an explicit .cmd path, with no variable spelled PATH",
        files: ["first/ordx.cmd"],
        program: (d) => at(d, "first", "ordx.cmd"),
        env: (d) => ({ Path: at(d, "first") }),
        bunStartsBatch: true,
        childProcessStartsBatch: false,
        predicted: true,
      },
      {
        name: "an explicit .cmd path with a trailing dot, which Windows drops",
        files: ["first/ordx.cmd"],
        program: (d) => `${at(d, "first", "ordx.cmd")}.`,
        env: (d) => ({ Path: at(d, "first") }),
        bunStartsBatch: true,
        childProcessStartsBatch: false,
        predicted: true,
      },
      {
        name: "PATH and Path disagree, PATH holding the .cmd: Bun reads PATH",
        files: ["first/ordx.cmd", "second/ordx.exe"],
        program: bare,
        env: (d) => ({ PATH: at(d, "first"), Path: at(d, "second") }),
        bunStartsBatch: false,
        childProcessStartsBatch: true,
        predicted: true,
      },
      {
        name: "margin: an .exe beside a .cmd in one directory — Bun runs the .exe",
        files: ["first/ordx.exe", "first/ordx.cmd"],
        program: bare,
        env: (d) => ({ PATH: at(d, "first") }),
        bunStartsBatch: false,
        predicted: true,
      },
      {
        name: "only Path is set — Bun 1.4 finds the .cmd through it",
        files: ["first/ordx.cmd"],
        program: bare,
        env: (d) => ({ Path: at(d, "first") }),
        bunStartsBatch: true,
        predicted: true,
      },
      {
        name: "PATH and Path disagree, Path holding the .cmd — Bun.spawn finds it, node:child_process does not",
        files: ["first/ordx.exe", "second/ordx.cmd"],
        program: bare,
        env: (d) => ({ PATH: at(d, "first"), Path: at(d, "second") }),
        bunStartsBatch: true,
        childProcessStartsBatch: false,
        predicted: true,
      },
      {
        name: "margin: a quoted PATH entry — Bun passes it over",
        files: ["first/ordx.cmd"],
        program: bare,
        env: (d) => ({ PATH: `"${at(d, "first")}"` }),
        bunStartsBatch: false,
        predicted: true,
      },
      {
        name: "margin: a path written with a slash — Bun hands it to libuv, which starts no .cmd",
        files: ["first/ordx.cmd"],
        dirs: ["empty"],
        program: (d) => at(d, "first", "ordx").replaceAll("\\", "/"),
        env: (d) => ({ PATH: at(d, "empty") }),
        bunStartsBatch: false,
        predicted: true,
      },
    ];

    let root = "";

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), "nimbus-batch-lookup-"));
    });

    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });

    function stage(dir: string, layout: Layout): void {
      for (const sub of layout.dirs ?? []) {
        mkdirSync(join(dir, sub), { recursive: true });
      }
      for (const file of layout.files) {
        const path = join(dir, file);
        mkdirSync(dirname(path), { recursive: true });
        if (file.endsWith(".exe")) {
          copyFileSync(HOSTNAME, path);
        } else {
          writeFileSync(path, `@echo off\r\necho BATCH-RAN:${basename(file)}\r\n`);
        }
      }
    }

    /** Bun 1.4's own refusal of a metacharacter argument to a .bat/.cmd, which names a batch file. */
    function refusedForBatchFile(e: unknown): boolean {
      return e instanceof Error && e.message.includes("cmd.exe special character");
    }

    /** Whether cmd.exe parsed the argument when `Bun.spawn` started `program`. */
    async function parsedViaBunSpawn(
      program: string,
      env: Record<string, string>,
      cwd: string | undefined,
    ): Promise<boolean> {
      try {
        const proc = Bun.spawn([program, ARGUMENT], {
          env,
          ...(cwd === undefined ? {} : { cwd }),
          stdout: "pipe",
          stderr: "pipe",
        });
        await proc.exited;
        return (await new Response(proc.stdout).text()).includes(MARK);
      } catch (e) {
        // Bun 1.4 refuses a cmd.exe metacharacter in an argument to a batch file BEFORE starting
        // it, so a refusal of that kind proves Bun's lookup found a batch file.
        return refusedForBatchFile(e);
      }
    }

    /** Whether cmd.exe parsed the argument when `node:child_process` started `program`. */
    function parsedViaChildProcess(
      program: string,
      env: Record<string, string>,
      cwd: string | undefined,
    ): Promise<boolean> {
      return new Promise((resolve) => {
        let out = "";
        try {
          const child = spawn(program, [ARGUMENT], { env, cwd });
          child.stdout.on("data", (chunk: Buffer) => {
            out += chunk.toString();
          });
          child.on("error", (e) => resolve(refusedForBatchFile(e)));
          child.on("close", () => resolve(out.includes(MARK)));
        } catch (e) {
          resolve(refusedForBatchFile(e));
        }
      });
    }

    for (const [index, layout] of LAYOUTS.entries()) {
      test(layout.name, async () => {
        const dir = join(root, String(index));
        mkdirSync(dir);
        stage(dir, layout);
        const program = layout.program(dir);
        const env = { SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows", ...layout.env(dir) };
        const cwd = layout.cwd === undefined ? undefined : join(dir, layout.cwd);
        const viaBunSpawn = await parsedViaBunSpawn(program, env, cwd);
        const viaChildProcess = await parsedViaChildProcess(program, env, cwd);
        const predicted = mayRunAsBatchFile(program, env, cwd === undefined ? {} : { cwd });
        // Never no where a batch file ran: that would be an argument cmd.exe parsed unchecked.
        expect({ ran: viaBunSpawn || viaChildProcess, predicted }).not.toEqual({
          ran: true,
          predicted: false,
        });
        expect({ viaBunSpawn, viaChildProcess, predicted }).toEqual({
          viaBunSpawn: layout.bunStartsBatch,
          viaChildProcess: layout.childProcessStartsBatch ?? layout.bunStartsBatch,
          predicted: layout.predicted,
        });
      });
    }
  },
);
