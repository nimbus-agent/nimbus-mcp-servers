// Metadata, interpreted values, the allowlist and the review regressions.

import { describe, expect, it } from "bun:test";
import { scanNamespacedManifest, trimTrailingSpaces } from "../src/manifest-scan.ts";
import { doc, refused, scan } from "./manifest-scan-fixtures.ts";

describe("scanNamespacedManifest: metadata", () => {
  const head = ["apiVersion: v1", "kind: Pod"];

  it("refuses flow, scalar and block-scalar metadata", () => {
    refused(doc(...head, "metadata: {name: a, namespace: other}"), /anchors, aliases, tags/);
    refused(doc(...head, "metadata: x"), /must be a block mapping/);
    refused(doc(...head, "metadata: |", "  name: a"), /must be a block mapping/);
    refused(doc(...head, "metadata: null"), /must be a block mapping/);
  });

  it("refuses metadata that opens with a list or a bare scalar", () => {
    refused(doc(...head, "metadata:", "  - name: a"), /must be a block mapping/);
    refused(doc(...head, "metadata:", "  justtext"), /must be a block mapping/);
  });

  it("refuses a quoted key directly under metadata, including a quoted namespace", () => {
    refused(doc(...head, "metadata:", "  name: a", '  "namespace": other'), /plain key/);
    refused(doc(...head, "metadata:", '  "name": a'), /plain key/);
    refused(doc(...head, "metadata:", "  name: a", "  'namespace': other"), /plain key/);
  });

  it("refuses an indentation that falls between metadata's children and column 0", () => {
    refused(
      doc(...head, "metadata:", "    name: a", "  namespace: other"),
      /inconsistent indentation/,
    );
  });

  it("reads children at the first child's indentation only", () => {
    const text = doc(
      ...head,
      "metadata:",
      "    name: a",
      "    labels:",
      "      namespace: ignored",
      "    namespace: shop",
    );
    expect(scan(text)).toEqual([{ apiVersion: "v1", kind: "Pod", name: "a", namespace: "shop" }]);
  });

  it("a namespace that differs from the argument is refused, as is a case difference", () => {
    refused(
      doc(...head, "metadata:", "  name: a", "  namespace: other"),
      /differs from the namespace argument/,
    );
    refused(doc(...head, "metadata:", "  name: a", "  namespace: Shop"), /differs/);
    expect(scan(doc(...head, "metadata:", "  name: a", "  namespace: Shop"), "Shop")).toHaveLength(
      1,
    );
  });

  it("a dash line at the child level belongs to the previous key, not to metadata", () => {
    const text = doc(
      ...head,
      "metadata:",
      "  name: a",
      "  finalizers:",
      "  - namespace: other",
      "  namespace: shop",
    );
    expect(scan(text)).toEqual([{ apiVersion: "v1", kind: "Pod", name: "a", namespace: "shop" }]);
  });

  it("a block scalar under metadata hides a namespace-looking line", () => {
    const text = doc(
      ...head,
      "metadata:",
      "  name: a",
      "  annotations: |",
      "    namespace: other",
      "  namespace: shop",
    );
    expect(scan(text)).toEqual([{ apiVersion: "v1", kind: "Pod", name: "a", namespace: "shop" }]);
  });

  it("an interpreted value may not continue on a more-indented line", () => {
    refused(
      doc(...head, "metadata:", "  name: a", "  namespace: shop", "    -evil"),
      /must fit on one line/,
    );
    refused(
      doc("apiVersion: v1", "kind: Pod", "  Deployment", "metadata:", "  name: a"),
      /must fit on one line/,
    );
    refused(
      doc("apiVersion: apps/v1", "", "  v2", "kind: Deployment", "metadata:", "  name: a"),
      /must fit on one line/,
    );
  });
});

describe("scanNamespacedManifest: interpreted values", () => {
  const meta = (value: string) =>
    doc("apiVersion: v1", "kind: Pod", "metadata:", `  name: ${value}`);

  it("refuses an escape in a double-quoted kind, apiVersion, name or namespace", () => {
    refused(
      doc("apiVersion: v1", 'kind: "Cluster\\u0052ole"', "metadata:", "  name: a"),
      /cannot read with certainty/,
    );
    refused(
      doc('apiVersion: "v\\x31"', "kind: Pod", "metadata:", "  name: a"),
      /cannot read with certainty/,
    );
    refused(meta('"a\\nb"'), /cannot read with certainty/);
    refused(
      doc("apiVersion: v1", "kind: Pod", "metadata:", '  namespace: "sh\\x6fp"'),
      /cannot read with certainty/,
    );
  });

  it("refuses a plain value YAML 1.1 reads as a boolean, null or number", () => {
    for (const v of [
      "yes",
      "No",
      "true",
      "OFF",
      "null",
      "y",
      "n",
      "123",
      "1e3",
      "0x1f",
      "010",
      "1:30",
      "2001-12-14",
    ]) {
      refused(meta(v), /must be quoted|cannot read with certainty/);
    }
    expect(scan(meta('"123"'))).toHaveLength(1);
    expect(scan(meta("web-1"))).toHaveLength(1);
  });

  it("refuses a missing, empty, block or oddly spelled value", () => {
    refused(
      doc("apiVersion: v1", "kind:", "metadata:", "  name: a"),
      /plain or simply quoted scalar/,
    );
    refused(
      doc("apiVersion: v1", "kind: |", "  Pod", "metadata:", "  name: a"),
      /plain or simply quoted scalar/,
    );
    refused(
      doc("apiVersion: v1", "kind: Pod # c", "metadata:", "  name: a b"),
      /cannot read with certainty/,
    );
    refused(
      doc("apiVersion: v1", "kind: Pod#x", "metadata:", "  name: a"),
      /cannot read with certainty/,
    );
    refused(
      doc("apiVersion: v1", "kind: ' Pod'", "metadata:", "  name: a"),
      /cannot read with certainty/,
    );
  });

  it("strips a trailing comment from an interpreted value", () => {
    expect(
      scan(doc("apiVersion: v1 # core", "kind: Pod   # pod", "metadata:", "  name: a # n")),
    ).toEqual([{ apiVersion: "v1", kind: "Pod", name: "a" }]);
  });
});

describe("scanNamespacedManifest: the allowlist", () => {
  const meta = ["metadata:", "  name: x"];

  it("refuses cluster-scoped kinds and kinds off the list, naming the kind", () => {
    const kinds: [string, string][] = [
      ["ClusterRole", "rbac.authorization.k8s.io/v1"],
      ["ClusterRoleBinding", "rbac.authorization.k8s.io/v1"],
      ["Namespace", "v1"],
      ["Node", "v1"],
      ["PersistentVolume", "v1"],
      ["StorageClass", "storage.k8s.io/v1"],
      ["CustomResourceDefinition", "apiextensions.k8s.io/v1"],
      ["MutatingWebhookConfiguration", "admissionregistration.k8s.io/v1"],
      ["List", "v1"],
      ["Widget", "example.com/v1"],

      ["constructor", "v1"],
    ];
    for (const [kind, apiVersion] of kinds) {
      refused(
        doc(`apiVersion: ${apiVersion}`, `kind: ${kind}`, ...meta),
        /not on the namespaced allowlist/,
      );
    }
  });

  it("pairs the group with the kind: a CRD named like a core kind is refused", () => {
    refused(doc("apiVersion: example.com/v1", "kind: Service", ...meta), /not the one paired/);
    refused(doc("apiVersion: apps/v1", "kind: Service", ...meta), /not the one paired/);
    refused(doc("apiVersion: v1", "kind: Deployment", ...meta), /not the one paired/);
    refused(doc("apiVersion: extensions/v1beta1", "kind: Ingress", ...meta), /not the one paired/);
    refused(
      doc("apiVersion: autoscaling/v3", "kind: HorizontalPodAutoscaler", ...meta),
      /not the one paired/,
    );
  });

  it("is case-sensitive", () => {
    refused(doc("apiVersion: v1", "kind: pod", ...meta), /not on the namespaced allowlist/);
    refused(doc("apiVersion: V1", "kind: Pod", ...meta), /not the one paired/);
  });
});

describe("scanNamespacedManifest: odd names", () => {
  it("refuses __proto__ as a kind and an underscore number as a name", () => {
    refused(
      doc("apiVersion: v1", "kind: __proto__", "metadata:", "  name: a"),
      /cannot read with certainty/,
    );
    refused(
      doc("apiVersion: v1", "kind: Pod", "metadata:", "  name: 1_000"),
      /cannot read with certainty/,
    );
  });
});

describe("scanNamespacedManifest: round-1 review fixes", () => {
  const CM = ["apiVersion: v1", "kind: ConfigMap", "metadata:", "  name: x"];

  it("refuses a top-level items list: kubectl would flatten it and apply the items instead", () => {
    // Proven with kubectl v1.36.1 `label --local`: a ConfigMap wrapper with a ClusterRole item.
    const exploit = doc(
      ...CM,
      "items:",
      "  - apiVersion: rbac.authorization.k8s.io/v1",
      "    kind: ClusterRole",
      "    metadata:",
      "      name: evil",
    );
    refused(exploit, /top-level items key is not accepted.*\(key items\)/);
    refused(doc(...CM, "items: []"), /anchors, aliases, tags/);
    refused(doc("items:", "  - a", ...CM), /top-level items key/);
    refused(doc(...CM, "items: x"), /top-level items key/);
  });

  it("still allows a nested items key (volume projections)", () => {
    const text = doc(
      "apiVersion: v1",
      "kind: Pod",
      "metadata:",
      "  name: p",
      "spec:",
      "  volumes:",
      "    - name: v",
      "      configMap:",
      "        name: c",
      "        items:",
      "          - key: a",
      "            path: b",
    );
    expect(scan(text)).toHaveLength(1);
  });

  it("requires metadata.name in every document, and refuses generateName", () => {
    refused(
      doc("apiVersion: v1", "kind: Pod", "metadata:", "  labels:", "    a: b"),
      /needs metadata.name/,
    );
    refused(doc("apiVersion: v1", "kind: Pod", "metadata:"), /needs metadata.name/);
    refused(
      doc("apiVersion: v1", "kind: Pod", "metadata:", "  generateName: p-"),
      /generateName is not accepted.*\(key generateName\)/,
    );
    refused(
      doc("apiVersion: v1", "kind: Pod", "metadata:", "  name: p", "  generateName: p-"),
      /generateName is not accepted/,
    );
  });

  it("holds metadata.name to a DNS-subdomain charset", () => {
    const withName = (n: string) => doc("apiVersion: v1", "kind: Pod", "metadata:", `  name: ${n}`);
    for (const bad of ["Api", "a_b", "-a", "a-", ".a", "a b", "a/b", '"A"']) {
      refused(withName(bad), /cannot read with certainty/);
    }
    refused(withName("a".repeat(254)), /cannot read with certainty/);
    expect(scan(withName("a.b-c"))).toHaveLength(1);
    expect(scan(withName("a".repeat(253)))).toHaveLength(1);
    expect(scan(withName('"web-1"'))).toHaveLength(1);
  });

  it("never echoes manifest text; only the rule, the place and a plain key name", () => {
    const secret = "hunter2-AKIA";
    const probes = [
      doc(
        "apiVersion: v1",
        "kind: Secret",
        "metadata:",
        "  name: s",
        "stringData:",
        `  pw: @${secret}`,
      ),
      doc(
        "apiVersion: v1",
        "kind: Secret",
        "metadata:",
        "  name: s",
        "stringData:",
        `  pw: "${secret}`,
      ),
      doc(
        "apiVersion: v1",
        "kind: Secret",
        "metadata:",
        "  name: s",
        "stringData:",
        `  pw: ${secret}: x`,
      ),
      doc(`${secret}`, "apiVersion: v1"),
      doc("apiVersion: v1", `kind: ${secret}`, "metadata:", "  name: s"),
      doc("apiVersion: v1", "kind: Secret", "metadata:", `  name: ${secret}`),
      doc("apiVersion: v1", "kind: Secret", "metadata:", "  name: s", `  namespace: ${secret}`),
      doc(`"${secret}": x`),
      doc("apiVersion: v1", "kind: Secret", "metadata:", `  "${secret}": x`),
      doc("apiVersion: v1", "kind: Secret", "metadata: ", `  ${secret}`),
      `--- ${secret}\n`,
      `%${secret}\n`,
    ];
    for (const p of probes) {
      let message = "";
      try {
        scan(p);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toMatch(/^manifest refused/);
      expect(message).not.toContain(secret);
    }
  });

  it("echoes a key name only when it is a plain key", () => {
    refused(doc("items: 1"), /\(key items\)/);
    try {
      scan(doc("apiVersion: v1", "kind: Pod", "metadata:", '  "na me": x'));
      throw new Error("no throw");
    } catch (e) {
      expect(String(e)).not.toContain("na me");
    }
  });
});

describe("scanNamespacedManifest: linear time", () => {
  it("trimTrailingSpaces trims only trailing spaces", () => {
    expect(trimTrailingSpaces("a b   ")).toBe("a b");
    expect(trimTrailingSpaces("   ")).toBe("");
    expect(trimTrailingSpaces("a\t ")).toBe("a\t");
  });

  it("a value with a quarter-million interior spaces scans in well under a second", () => {
    // A trailing-space regex retried from every space of the run: this took 12 s before.
    const manifest = `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: web\ndata:\n  k: a${" ".repeat(250_000)}b\n`;
    const started = performance.now();
    expect(scanNamespacedManifest(manifest, "shop")).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("scanNamespacedManifest: quoted keys and plain list items", () => {
  const head = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n";

  it("reads past an escaped quote inside a quoted key, of either style", () => {
    expect(scan(`${head}data:\n  "a\\"b": x\n  'c''d': y\n`)).toHaveLength(1);
  });

  it("accepts a list item that is a plain scalar", () => {
    expect(scan(`${head}data:\n  list:\n  - one\n  - two\n`)).toHaveLength(1);
  });
});

describe("scanNamespacedManifest: a metadata line with no key", () => {
  it("refuses it", () => {
    refused(
      doc("apiVersion: v1", "kind: ConfigMap", "metadata:", "  name: c", "  bare"),
      /a line under metadata must be/,
    );
  });
});
