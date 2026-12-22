/** What is derived from a key never reaches a message. */

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addToRegistry,
  derivePublicKey,
  loadIndex,
  packForRegistry,
  planPublish,
} from "./publish-registry.ts";
import {
  fakeBuild,
  fakeConnector,
  ID,
  indexWith,
  keyedSetup,
  OTHER_SEED_B64,
  PACKED_BYTES,
  PUB_B64,
  PUBLISHER,
  scratch,
  useScratch,
} from "./publish-registry-fixtures.ts";

useScratch();

describe("no key-derived value reaches a message", () => {
  test("a publisher-key refusal names the registry's key, not the supplied one", () => {
    const index = indexWith({
      [ID]: { publisher: { id: "nimbus", key: derivePublicKey(OTHER_SEED_B64) }, versions: {} },
    });
    const plan = planPublish(index, ID, "0.2.0", PUBLISHER);
    const reason = plan.action === "refuse" ? plan.reason : "";
    expect(reason).toContain(derivePublicKey(OTHER_SEED_B64));
    expect(reason).not.toContain(PUBLISHER.key);
  });

  test("a root-key refusal does not name the key derived from the supplied seed", async () => {
    const s = keyedSetup(undefined);
    writeFileSync(
      join(s.registry, "index.json"),
      JSON.stringify({ ...indexWith({}), rootKey: PUB_B64 }),
    );
    writeFileSync(s.packageFile, PACKED_BYTES);
    writeFileSync(s.scoresFile, "{}");
    let message = "";
    try {
      await addToRegistry(s.add, { log: () => {}, run: async () => 0 });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/root key/);
    expect(message).not.toContain(derivePublicKey(OTHER_SEED_B64));
    expect(message).not.toContain(OTHER_SEED_B64);
  });

  test("a key file that is not a seed is refused without quoting it", async () => {
    const s = keyedSetup(indexWith({}));
    writeFileSync(s.pack.publisherKeyFile, "pretend-this-is-secret", { mode: 0o600 });
    const run = packForRegistry(s.pack, { build: fakeBuild, log: () => {}, run: async () => 0 });
    await expect(run).rejects.toThrow(/is not one line of base64/);
    await expect(run).rejects.not.toThrow(/pretend-this-is-secret/);
  });

  test("a key path that is a directory or missing is refused", async () => {
    const s = keyedSetup(indexWith({}));
    const deps = { build: fakeBuild, log: () => {}, run: async () => 0 };
    await expect(
      packForRegistry({ ...s.pack, publisherKeyFile: s.registry }, deps),
    ).rejects.toThrow(/not a regular file/);
    await expect(
      addToRegistry({ ...s.add, rootKeyFile: join(scratch, "nope.key") }, deps),
    ).rejects.toThrow(/root key file .* does not exist/);
  });

  test("an index.json that is not a regular file is refused", () => {
    mkdirSync(join(scratch, "index.json"));
    expect(() => loadIndex(scratch)).toThrow(/not a regular file/);
  });

  test("an empty publisher id is refused", async () => {
    await expect(
      packForRegistry(
        {
          cli: "nimbus",
          registryDir: scratch,
          publisherKeyFile: "x",
          publisherId: " ",
          packageFile: join(scratch, "p.tgz"),
          connectorDir: fakeConnector(),
        },
        { build: fakeBuild, log: () => {}, run: async () => 0 },
      ),
    ).rejects.toThrow(/publisher id is empty/);
  });
});
