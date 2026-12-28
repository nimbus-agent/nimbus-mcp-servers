import { describe, expect, test } from "bun:test";
import {
  batchArgumentRefusal,
  cmdMetacharacterIn,
  isBatchFileName,
  mayRunAsBatchFile,
} from "./windows-batch-args.ts";

/**
 * These run on every OS: the filesystem and the platform are injected, so the Windows rule is
 * verified on the Linux leg that measures coverage too. Two things only Windows can show: whether
 * the lookup modelled here is the one Bun really does — the Windows-only block at the end — and
 * the refusal end to end, a `.cmd` on PATH spawned through `nimbusSpawn`, which is
 * `nimbus-spawn.test.ts`'s.
 */

const LF = String.fromCharCode(0x0a);
const CR = String.fromCharCode(0x0d);
const TAB = String.fromCharCode(0x09);
const NUL = String.fromCharCode(0);

const CWD = "C:\\work";

/** An `exists` that knows exactly these paths, compared case-insensitively as NTFS does. */
function fsWith(...paths: string[]): (path: string) => boolean {
  const known = new Set(paths.map((p) => p.toLowerCase()));
  return (path) => known.has(path.toLowerCase());
}

/** An `exists` that fails the test if it is consulted at all. */
function untouchedFs(path: string): boolean {
  throw new Error(`the filesystem was consulted for ${path}`);
}

describe("cmdMetacharacterIn", () => {
  test("finds nothing in the values the connectors pass", () => {
    for (const value of [
      "my-rg_1.prod",
      "gcr.io/p1/api:2",
      "us-docker.pkg.dev/p/r/img@sha256:abc123",
      "/aws/lambda/my-fn#1",
      "arn:aws:ecs:us-east-1:123456789012:cluster/c1",
      "00000000-0000-4000-8000-000000000000",
      "has a space",
      "user@example.com",
      "a,b;c=d",
      "RUNNER~1",
      "C:\\Users\\me\\AppData\\Local\\Temp\\nimbus-aws-lambda-x\\payload.json",
    ]) {
      expect({ value, found: cmdMetacharacterIn(value) }).toEqual({ value, found: undefined });
    }
  });

  test("finds each character cmd.exe acts on, wherever it sits", () => {
    for (const ch of ["%", "!", '"', "&", "|", "<", ">", "^", "(", ")"]) {
      expect(cmdMetacharacterIn(`${ch}start`)).toBe(ch);
      expect(cmdMetacharacterIn(`mid${ch}dle`)).toBe(ch);
      expect(cmdMetacharacterIn(`end${ch}`)).toBe(ch);
    }
  });

  test("finds a line break or any other control character", () => {
    for (const ch of [LF, CR, TAB, NUL, String.fromCharCode(0x1f)]) {
      expect(cmdMetacharacterIn(`a${ch}b`)).toBe(ch);
    }
  });

  test("reports the first offending character", () => {
    expect(cmdMetacharacterIn("a&b|c")).toBe("&");
    expect(cmdMetacharacterIn("a%PATH%&b")).toBe("%");
  });
});

describe("isBatchFileName", () => {
  test("is true for a .cmd or .bat, in any case and with any directory", () => {
    for (const name of [
      "az.cmd",
      "AZ.CMD",
      "gcloud.Cmd",
      "x.bat",
      "C:\\tools\\az.cmd",
      "./az.bat",
    ]) {
      expect({ name, batch: isBatchFileName(name) }).toEqual({ name, batch: true });
    }
  });

  test("is true with the trailing dots and spaces Windows drops from a file name", () => {
    for (const name of ["az.cmd.", "az.cmd ", "az.bat. .", "az.cmd..."]) {
      expect({ name, batch: isBatchFileName(name) }).toEqual({ name, batch: true });
    }
  });

  test("is false for anything else", () => {
    for (const name of ["az", "az.exe", "az.cmd.exe", "cmd", "az.cmdx", "batch", "az.com"]) {
      expect({ name, batch: isBatchFileName(name) }).toEqual({ name, batch: false });
    }
  });
});

describe("mayRunAsBatchFile", () => {
  /** `mayRunAsBatchFile` against a filesystem holding exactly `exists`, in {@link CWD}. */
  function may(
    bin: string,
    env: Record<string, string | undefined>,
    exists: (path: string) => boolean,
  ): boolean {
    return mayRunAsBatchFile(bin, env, { exists, cwd: CWD });
  }

  test("a name that is itself a batch file is one, without looking at the filesystem", () => {
    expect(may("C:\\tools\\az.cmd", {}, untouchedFs)).toBe(true);
    expect(may("az.bat", {}, untouchedFs)).toBe(true);
  });

  test("a name ending in .exe is not one, without looking at the filesystem", () => {
    // Bun looks such a name up as written, and no runtime hands an .exe to cmd.exe.
    expect(may("aws.exe", { PATH: "C:\\bin" }, untouchedFs)).toBe(false);
    expect(may("C:\\x\\kubectl.EXE", { PATH: "C:\\bin" }, untouchedFs)).toBe(false);
  });

  test("a name ending in .com is looked up like any other, so a .com.cmd counts", () => {
    // Bun appends .exe, .cmd and .bat to every name that does not already end in one of them.
    expect(may("tool.com", { PATH: "C:\\bin" }, fsWith("C:\\bin\\tool.com.cmd"))).toBe(true);
    expect(may("tool.com", { PATH: "C:\\bin" }, fsWith("C:\\bin\\tool.com"))).toBe(false);
  });

  test("the first directory on PATH that holds the name decides", () => {
    const env = { PATH: "C:\\first;C:\\second" };
    // The AWS CLI v2 installer's aws.exe ahead of a leftover pip-installed v1's aws.cmd: Bun runs
    // the .exe, and nothing after it on PATH matters.
    expect(may("aws", env, fsWith("C:\\first\\aws.exe", "C:\\second\\aws.cmd"))).toBe(false);
    expect(may("aws", env, fsWith("C:\\first\\aws.cmd", "C:\\second\\aws.exe"))).toBe(true);
    expect(may("aws", env, fsWith("C:\\second\\aws.bat"))).toBe(true);
    expect(may("aws", env, fsWith("C:\\second\\aws.exe"))).toBe(false);
  });

  test("a .cmd or .bat beside an .exe in that first directory still counts", () => {
    // Bun tries .exe first and would run it; this does not lean on that order.
    const env = { PATH: "C:\\first" };
    expect(may("aws", env, fsWith("C:\\first\\aws.exe", "C:\\first\\aws.cmd"))).toBe(true);
    expect(may("aws", env, fsWith("C:\\first\\aws.exe", "C:\\first\\aws.bat"))).toBe(true);
  });

  test("a name found nowhere is not one", () => {
    expect(may("az", { PATH: "C:\\a;C:\\b" }, () => false)).toBe(false);
  });

  test("without a PATH variable that is set and not empty only the working directory is looked in", () => {
    // Bun hands such a name to libuv, which starts only a .com or an .exe.
    for (const env of [{}, { PATH: "" }, { Path: "" }, { PATH: undefined }, { HOME: "C:\\x" }]) {
      expect({ env, batch: may("az", env, fsWith()) }).toEqual({ env, batch: false });
      // Bun 1.4 searches the working directory, so a batch file there counts even with no PATH.
      expect({ env, batch: may("az", env, fsWith("C:\\work\\az.cmd")) }).toEqual({
        env,
        batch: true,
      });
      expect({ env, batch: may("C:\\sdk\\bin\\gcloud", env, untouchedFs) }).toEqual({
        env,
        batch: false,
      });
    }
  });

  test("the variable counts in every spelling, though Bun reads only PATH", () => {
    for (const key of ["PATH", "Path", "path"]) {
      expect(may("gcloud", { [key]: "C:\\sdk\\bin" }, fsWith("C:\\sdk\\bin\\gcloud.cmd"))).toBe(
        true,
      );
    }
  });

  test("each spelling is searched on its own, and a batch file found first on any one counts", () => {
    const exists = fsWith("C:\\exe\\az.exe", "C:\\cmd\\az.cmd");
    expect(may("az", { PATH: "C:\\exe", Path: "C:\\cmd" }, exists)).toBe(true);
    expect(may("az", { PATH: "C:\\cmd", Path: "C:\\exe" }, exists)).toBe(true);
    expect(may("az", { PATH: "C:\\exe", Path: "C:\\exe;C:\\cmd" }, exists)).toBe(false);
  });

  test("entries are searched as written and, separately, without quotes and whitespace", () => {
    // Bun reads an entry as written, so it never finds anything behind quotes; cmd.exe strips them.
    const env = { PATH: `C:\\a; "C:\\Program Files\\Azure" ;C:\\b` };
    expect(may("az", env, fsWith("C:\\Program Files\\Azure\\az.cmd"))).toBe(true);
    // Stripped, the quoted entry holds an .exe ahead of C:\b's batch file; as written, it is
    // passed over, and C:\b's batch file is found first.
    expect(may("az", env, fsWith("C:\\Program Files\\Azure\\az.exe", "C:\\b\\az.cmd"))).toBe(true);
    expect(may("az", env, fsWith("C:\\a\\az.exe", "C:\\b\\az.cmd"))).toBe(false);
  });

  test("an empty entry is skipped", () => {
    expect(may("az", { PATH: ";;C:\\a;" }, fsWith("C:\\a\\az.cmd"))).toBe(true);
  });

  test("a relative PATH entry is resolved against the current directory", () => {
    expect(may("az", { PATH: "tools" }, fsWith("C:\\work\\tools\\az.cmd"))).toBe(true);
  });

  test("the current directory is searched for a bare name", () => {
    // Bun 1.3 never looked there; Bun 1.4 does, unless NoDefaultCurrentDirectoryInExePath is set in
    // the spawned environment, so a batch file there counts.
    expect(may("az", { PATH: "C:\\bin" }, fsWith("C:\\work\\az.cmd"))).toBe(true);
    expect(may("az", { PATH: "C:\\bin" }, fsWith("C:\\work\\az.exe"))).toBe(false);
  });

  test("a name with a directory is looked up in that directory alone, never on PATH", () => {
    const env = { PATH: "C:\\bin" };
    expect(may("tools\\az", env, fsWith("C:\\work\\tools\\az.cmd"))).toBe(true);
    expect(may("tools\\az", env, fsWith("C:\\bin\\tools\\az.cmd", "C:\\bin\\az.cmd"))).toBe(false);
    expect(may("C:\\sdk\\bin\\gcloud", env, fsWith("C:\\sdk\\bin\\gcloud.cmd"))).toBe(true);
    expect(may("C:\\sdk\\bin\\gcloud", env, fsWith("C:\\sdk\\bin\\gcloud.exe"))).toBe(false);
    // Bun hands a name written with / to libuv instead, which starts no batch file; it is looked
    // up here all the same.
    expect(may("C:/sdk/bin/gcloud", env, fsWith("C:\\sdk\\bin\\gcloud.cmd"))).toBe(true);
  });

  test("the working directory and then the spawn environment's PATH are searched, in Bun's order, and never this process's", () => {
    const looked: string[] = [];
    mayRunAsBatchFile(
      "nimbus-batch-probe",
      { PATH: "C:\\elsewhere;C:\\later" },
      {
        exists: (path) => {
          looked.push(path);
          return false;
        },
        cwd: CWD,
      },
    );
    expect(looked).toEqual([
      "C:\\work\\nimbus-batch-probe.exe",
      "C:\\work\\nimbus-batch-probe.cmd",
      "C:\\work\\nimbus-batch-probe.bat",
      "C:\\elsewhere\\nimbus-batch-probe.exe",
      "C:\\elsewhere\\nimbus-batch-probe.cmd",
      "C:\\elsewhere\\nimbus-batch-probe.bat",
      "C:\\later\\nimbus-batch-probe.exe",
      "C:\\later\\nimbus-batch-probe.cmd",
      "C:\\later\\nimbus-batch-probe.bat",
    ]);
  });
});

describe("batchArgumentRefusal", () => {
  test("with no probe given, a program no file on disk holds is not refused", () => {
    // The real filesystem answers, and a path that is not there is not a batch file.
    expect(
      batchArgumentRefusal(
        ["nimbus-no-such-cli", "a&b"],
        { PATH: "C:\\nimbus-no-such-folder" },
        { platform: "win32" },
      ),
    ).toBeUndefined();
  });

  const BATCH = "C:\\Azure\\wbin\\az.cmd";

  test("refuses a batch file whose arguments hold a character cmd.exe acts on", () => {
    const refusal = batchArgumentRefusal(
      [BATCH, "webapp", "list", "x&calc"],
      {},
      {
        platform: "win32",
        exists: untouchedFs,
        cwd: CWD,
      },
    );
    expect(refusal).toBe(
      `refused to run ${JSON.stringify(BATCH)}: it may start a Windows batch file, which ` +
        "cmd.exe parses again before the CLI sees its arguments, and argument 3 holds " +
        '"&", which cmd.exe would act on. Nothing was run.',
    );
  });

  test("names a control character by its code point, and never quotes the value", () => {
    const refusal = batchArgumentRefusal(
      [BATCH, `secret-value${LF}next`],
      {},
      {
        platform: "win32",
        cwd: CWD,
      },
    );
    expect(refusal).toContain("argument 1 holds the control character U+000A");
    expect(refusal).not.toContain("secret-value");
  });

  test("refuses a bare name that resolves to a batch file on the spawn environment's PATH", () => {
    expect(
      batchArgumentRefusal(
        ["az", "--resource-group", "%AZURE_CLIENT_SECRET%"],
        {
          Path: "C:\\Azure\\wbin",
        },
        { platform: "win32", exists: fsWith("C:\\Azure\\wbin\\az.cmd"), cwd: CWD },
      ),
    ).toContain('argument 2 holds "%"');
  });

  test("lets a batch file's ordinary arguments through", () => {
    expect(
      batchArgumentRefusal(
        [BATCH, "webapp", "list", "--resource-group", "rg-1", "-o", "json"],
        {},
        {
          platform: "win32",
          exists: untouchedFs,
          cwd: CWD,
        },
      ),
    ).toBeUndefined();
  });

  test("judges the file that runs: an .exe found before a batch file of its name is let through", () => {
    // The AWS CLI v2 installer's aws.exe ahead of a leftover pip-installed v1's aws.cmd: Bun runs
    // the .exe, so a template body full of quotes reaches it untouched. Swap the two directories,
    // and the batch file is what would run.
    const exists = fsWith("C:\\v2\\aws.exe", "C:\\py\\Scripts\\aws.cmd");
    const command = ["aws", "cloudformation", "deploy", "--template-body", '{"a":1}'];
    expect(
      batchArgumentRefusal(
        command,
        { PATH: "C:\\v2;C:\\py\\Scripts" },
        { platform: "win32", exists, cwd: CWD },
      ),
    ).toBeUndefined();
    expect(
      batchArgumentRefusal(
        command,
        { PATH: "C:\\py\\Scripts;C:\\v2" },
        { platform: "win32", exists, cwd: CWD },
      ),
    ).toContain('argument 4 holds "\\""');
  });

  test("lets any argument through to a program that is not a batch file", () => {
    // aws.exe receives a CloudFormation template body full of quotes; no shell parses it again.
    expect(
      batchArgumentRefusal(
        ["aws.exe", "--template-body", '{"Resources":{}}'],
        {},
        {
          platform: "win32",
          exists: untouchedFs,
          cwd: CWD,
        },
      ),
    ).toBeUndefined();
    expect(
      batchArgumentRefusal(
        ["aws", "--template-body", '{"a":1}'],
        { PATH: "C:\\aws" },
        {
          platform: "win32",
          exists: fsWith("C:\\aws\\aws.exe"),
          cwd: CWD,
        },
      ),
    ).toBeUndefined();
  });

  test("looks at the filesystem only when an argument would otherwise be refused", () => {
    expect(
      batchArgumentRefusal(
        ["az", "webapp", "list"],
        { PATH: "C:\\Azure\\wbin" },
        {
          platform: "win32",
          exists: untouchedFs,
          cwd: CWD,
        },
      ),
    ).toBeUndefined();
  });

  test("applies on Windows only, where a spawned program's arguments are parsed again", () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(
        batchArgumentRefusal([BATCH, "x&calc"], {}, { platform, exists: untouchedFs, cwd: CWD }),
      ).toBeUndefined();
    }
  });

  test("has nothing to say about an empty command", () => {
    expect(
      batchArgumentRefusal([], {}, { platform: "win32", exists: untouchedFs }),
    ).toBeUndefined();
  });

  test("defaults to this process's platform", () => {
    const refusal = batchArgumentRefusal([BATCH, "x&calc"], {});
    expect(refusal === undefined).toBe(process.platform !== "win32");
  });
});
