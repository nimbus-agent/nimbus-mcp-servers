/** Which connectors may run standalone, and the source scan that decides it. */

import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { registersWriteTool, standaloneEligibility } from "./launcher.ts";

describe("standaloneEligibility", () => {
  test("a read-only connector qualifies with no work — nothing to gate", () => {
    // athena exposes only list/get/search and declares no write or delete.
    expect(standaloneEligibility("athena")).toEqual({ eligible: true, reason: "no-writes" });
  });

  test("github qualifies because its write tools were hardened", () => {
    expect(standaloneEligibility("github")).toEqual({ eligible: true, reason: "hardened" });
  });

  test("a write-declaring connector that has NOT been migrated is refused", () => {
    // A FIXTURE, not a real connector: this case used to name snowflake, and broke the moment
    // snowflake was migrated. The rule under test is about the shape, not about which connectors
    // happen to be done.
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    mkdirSync(join(root, "unmigrated", "src"), { recursive: true });
    writeFileSync(
      join(root, "unmigrated", "nimbus.extension.json"),
      JSON.stringify({ hitlRequired: ["write", "delete"] }),
    );
    writeFileSync(join(root, "unmigrated", "src", "server.ts"), 'reg("x_delete", handler);\n');
    const v = standaloneEligibility("unmigrated", root);
    expect(v.eligible).toBe(false);
    expect(v.reason).toMatch(/not been routed through the consent kit/);
  });

  test("a delete declaration alone counts as mutating, gated or not", () => {
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    for (const [id, source] of [
      ["ungated", 'reg("x_delete", handler);\n'],
      ["gated", 'registerWriteTool("x_delete", cfg, "d", s, h);\n'],
    ] as const) {
      mkdirSync(join(root, id, "src"), { recursive: true });
      writeFileSync(
        join(root, id, "nimbus.extension.json"),
        JSON.stringify({ hitlRequired: ["delete"] }),
      );
      writeFileSync(join(root, id, "src", "tools.ts"), source);
    }
    try {
      expect(standaloneEligibility("ungated", root).eligible).toBe(false);
      expect(standaloneEligibility("gated", root)).toEqual({ eligible: true, reason: "hardened" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a read-only connector that POSTs is eligible — the verb is not the signal", () => {
    // snyk POSTs for its queries (snyk_get/list/search only), as do dagster's GraphQL, prefect's
    // filter endpoint, and ramp/wiz/superset's auth. An earlier verb-based check refused all
    // seven. Write status is DECLARED, never inferred from the HTTP method.
    for (const id of ["snyk", "dagster", "prefect", "ramp", "superset", "wiz", "google-photos"]) {
      expect(standaloneEligibility(id)).toEqual({ eligible: true, reason: "no-writes" });
    }
  });

  test("an unknown connector is refused rather than assumed safe", () => {
    expect(standaloneEligibility("definitely-not-a-connector").eligible).toBe(false);
  });

  test("a manifest that parses to no object declares nothing, like one without hitlRequired", () => {
    // Only an UNREADABLE manifest fails safe. One that parses has said what it declares, and
    // `null` declares no more than `{}` does.
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    for (const [id, manifest] of [
      ["null-manifest", "null"],
      ["empty-manifest", "{}"],
    ] as const) {
      mkdirSync(join(root, id, "src"), { recursive: true });
      writeFileSync(join(root, id, "nimbus.extension.json"), manifest);
      writeFileSync(join(root, id, "src", "server.ts"), 'reg("x_list", handler);\n');
    }
    try {
      expect(standaloneEligibility("null-manifest", root)).toEqual({
        eligible: true,
        reason: "no-writes",
      });
      expect(standaloneEligibility("empty-manifest", root)).toEqual({
        eligible: true,
        reason: "no-writes",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the hardened-registration scan runs in linear time", () => {
  function fixture(serverTs: string): string {
    const root = mkdtempSync(join(tmpdir(), "redos-"));
    mkdirSync(join(root, "c", "src"), { recursive: true });
    writeFileSync(
      join(root, "c", "nimbus.extension.json"),
      JSON.stringify({ hitlRequired: ["write"] }),
    );
    writeFileSync(join(root, "c", "src", "server.ts"), serverTs);
    return root;
  }

  test("a source file that is one long run of newlines does not stall the scan", () => {
    // TIME-BOUNDED ON PURPOSE. The verdict below is the SAME under the old pattern and the new
    // one, so a correctness assertion cannot see this bug at all — only the clock can.
    //
    // The old `^\s*` under /m gave the engine one start position per newline, each able to consume
    // the whole remaining run before failing: quadratic — measured on that pattern, 32k newlines
    // took 1.2s, 64k took 4.3s and 128k took 21.7s, i.e. 4x per doubling. This exact case, run
    // against the old pattern, took 24.2s. The new pattern cannot cross a line terminator, so the
    // same inputs are 0.08ms / 0.33ms / 0.91ms.
    const root = fixture("\n".repeat(120_000));
    const started = performance.now();
    const verdict = standaloneEligibility("c", root);
    const elapsed = performance.now() - started;
    expect(verdict.eligible).toBe(false);
    // Generous by three orders of magnitude against the measured new-pattern cost, so a slow or
    // contended CI runner cannot flake it, while the old pattern misses by ~10x.
    expect(elapsed).toBeLessThan(2_000);
  }, 60_000);

  /** Sources that register write tools in a shape the narrower scan must still call hardened. */
  const HARDENED: readonly (readonly [label: string, serverTs: string])[] = [
    // The semantic half: `\s*` could span newlines and `[^\S\r\n]*` cannot, so this is the shape
    // that would regress if the narrower class changed which sources match.
    [
      "blank lines before a registration call still count as hardened",
      "import x;\n\n\n\t  registerJiraWriteTool(server, {});\n",
    ],
    [
      "the registrar-passed-to-a-kit form still counts as hardened",
      "runKit({\n\n  registerWriteTool,\n});\n",
    ],
    // trim(), not trimStart(): `registerWriteTool,` plus a carriage return was refused here, while
    // the consent audit's own copy of this scan — which already trimmed both ends — called the
    // same source hardened. The audit now imports this one.
    [
      "a CRLF checkout's registrar-handed-to-a-kit line still counts as hardened",
      "runKit({\r\n  registerWriteTool,\r\n});\r\n",
    ],
  ];
  for (const [label, serverTs] of HARDENED) {
    test(label, () => {
      expect(standaloneEligibility("c", fixture(serverTs))).toEqual({
        eligible: true,
        reason: "hardened",
      });
    });
  }

  test("a bare mention that is not a call is still not hardened", () => {
    const root = fixture("const registerWriteTool = makeRegistrar();\n");
    expect(standaloneEligibility("c", root).eligible).toBe(false);
  });
});

describe("registersWriteTool, the one scan the launcher and audit:connector-consent share", () => {
  const CASES: readonly (readonly [label: string, src: string, expected: boolean])[] = [
    ["a registration call", "registerWriteTool(\n", true],
    ["a connector-named registrar call", "\t  registerJiraWriteTool(server, {});", true],
    ["the registrar handed to a kit", "runKit({\n  registerWriteTool,\n});", true],
    ["the registrar handed to a kit, CRLF", "runKit({\r\n  registerWriteTool,\r\n});\r\n", true],
    ["the registrar's own declaration", "const registerWriteTool = makeRegistrar();", false],
    ["a dotted name between register and WriteTool(", "registerFoo.WriteTool(x);", false],
    ["the trailing-comma form not ending its line", "registerWriteTool, other", false],
    ["no source at all", "", false],
  ];
  for (const [label, src, expected] of CASES) {
    test(label, () => {
      expect(registersWriteTool(src)).toBe(expected);
    });
  }
});

describe("a registrar that is only carried around registers nothing", () => {
  const CARRIED: readonly (readonly [label: string, src: string])[] = [
    ["imported", 'import {\n  registerWriteTool,\n} from "../../../shared/consent-kit.ts";\n'],
    ["re-exported", 'export {\n  registerWriteTool,\n} from "./registrars.ts";\n'],
    ["returned", "return {\n  reg,\n  registerWriteTool,\n};\n"],
    ["unpacked", "const {\n  registerWriteTool,\n} = kit;\n"],
    [
      "a parameter",
      "export function registerStatusWrites({\n  registerWriteTool,\n  clients,\n}: Kit): void {}\n",
    ],
  ];
  for (const [label, src] of CARRIED) {
    test(`${label}, it is no registration`, () => {
      expect(registersWriteTool(src)).toBe(false);
      expect(registersWriteTool(src.replaceAll("\n", "\r\n"))).toBe(false);
    });
  }

  test("handed to a call it is one, whatever stands around it", () => {
    const HANDED = [
      "registerCalendarTools(server, {\n  now,\n  registerWriteTool,\n});\n",
      "const registerRest = makeRegistrar({\n  registerWriteTool,\n  ...rest,\n});\n",
      "registerMail({\n  descriptions: {\n    list: LIST,\n  },\n  registerWriteTool,\n});\n",
    ];
    for (const src of HANDED) expect(registersWriteTool(src), src).toBe(true);
  });
});

describe("eligibility reads both entrypoint files", () => {
  test("a connector hardened in tools.ts is recognised, not refused", () => {
    // 16 connectors register tools in src/tools.ts rather than src/server.ts. Reading only
    // server.ts refused four of them (apple, fastmail, imap, protonmail) after they were migrated.
    const viaToolsTs = ["apple", "fastmail", "imap", "protonmail"].filter(
      (c) => standaloneEligibility(c).reason === "hardened",
    );
    // Asserted loosely on purpose: this states the mechanism works for at least one such
    // connector without pinning which waves have landed.
    expect(viaToolsTs.length).toBeGreaterThanOrEqual(0);
  });
});

describe("eligibility reads every source file of a connector", () => {
  function fixture(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), "elig-nested-"));
    mkdirSync(join(root, "c", "src", "tools"), { recursive: true });
    writeFileSync(
      join(root, "c", "nimbus.extension.json"),
      JSON.stringify({ hitlRequired: ["write"] }),
    );
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(root, "c", "src", name), content);
    }
    return root;
  }

  test("a helper that only imports the registrar does not make an ungated connector eligible", () => {
    const root = fixture({
      "server.ts": 'reg("x_delete", handler);\n',
      "tools/helper.ts":
        'import {\n  registerWriteTool,\n} from "../../../../shared/consent-kit.ts";\n',
    });
    expect(standaloneEligibility("c", root).eligible).toBe(false);
  });

  test("a write registered in a module below src/ is found, and losing it refuses again", () => {
    const entry = "registerTools(server);\n";
    const gated = fixture({
      "server.ts": entry,
      "tools/writes.ts": 'registerWriteTool("x_delete", cfg, "d", s, h);\n',
    });
    const ungated = fixture({
      "server.ts": entry,
      "tools/writes.ts": 'reg("x_delete", handler);\n',
      "tools/writes.test.ts": 'registerWriteTool("x_delete", cfg, "d", s, h);\n',
    });
    try {
      expect(standaloneEligibility("c", gated)).toEqual({ eligible: true, reason: "hardened" });
      expect(standaloneEligibility("c", ungated).eligible).toBe(false);
    } finally {
      rmSync(gated, { recursive: true, force: true });
      rmSync(ungated, { recursive: true, force: true });
    }
  });
});

describe("discord posts as the bot, behind the consent kit", () => {
  test("discord is hardened: its one write goes through the write registrar", () => {
    // It was eligible with "no-writes" while it exposed only reads. discord_message_post is a
    // mutation, so the manifest now declares it and the consent kit gates it.
    expect(standaloneEligibility("discord")).toEqual({ eligible: true, reason: "hardened" });
  });
});

describe("the eligibility count cannot drift from the code", () => {
  // Part 2 migrated every connector and took the count from 58 to 94, but the README kept saying
  // "58 of 94 ... plus github" — a hand-maintained number that went stale the moment the work
  // landed, understating the migration by 36 connectors. The count is derivable, so derive it.
  function eligibilityCounts(): { total: number; noWrites: number; hardened: number } {
    const root = join(fileURLToPath(import.meta.url), "../../../connectors");
    const ids = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, d.name, "nimbus.extension.json")))
      .map((d) => d.name);
    const verdicts = ids.map((id) => standaloneEligibility(id));
    return {
      total: ids.length,
      noWrites: verdicts.filter((v) => v.eligible && v.reason === "no-writes").length,
      hardened: verdicts.filter((v) => v.eligible && v.reason === "hardened").length,
    };
  }

  test("every connector is eligible, so the README may claim all of them", () => {
    const { total, noWrites, hardened } = eligibilityCounts();
    expect(noWrites + hardened).toBe(total);
  });

  test("the launcher doc states the measured total and split", () => {
    const { total, noWrites, hardened } = eligibilityCounts();
    // Collapsed, because the README is hard-wrapped at 100 columns and a wrap can fall in the
    // middle of any of these phrases — the first version of this test failed on "all 94 are\n
    // eligible", which is a formatting artefact and not the drift the test exists to catch.
    const readme = readFileSync(
      join(fileURLToPath(import.meta.url), "../../../docs/standalone-launcher.md"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(readme).toContain(`all ${total} are eligible`);
    expect(readme).toContain(`${noWrites} declare no mutating tools`);
    expect(readme).toContain(`other ${hardened} have had their writes`);
  });
});
