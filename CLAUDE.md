# nimbus-mcp-servers — Claude Code Context

## What this repo is

The **107 first-party Nimbus MCP connectors**, extracted from the
[Nimbus monorepo](https://github.com/nimbus-agent/Nimbus) and published as a single npm package,
**`@nimbus-dev/connectors`**. Each connector is an MCP server over stdio, runnable by any MCP client
without a Nimbus gateway.

**Runtime:** Bun 1.2+ (CI and `.bun-version` pin 1.4.5) / TypeScript 7.x strict · **Linter:** Biome · **License:** AGPL-3.0-only

Read [`docs/architecture.md`](./docs/architecture.md) before changing structure, and
[`docs/adding-a-connector.md`](./docs/adding-a-connector.md) before adding or modifying one.

## Non-negotiables

Architectural constraints, not preferences. Do not suggest changes that violate them.

1. **Consent is structural.** Every mutating tool registers through `createWriteToolRegistrar` in
   `shared/consent-kit.ts` — never the raw MCP registration call. The consent gate lives in the
   registrar, not in a prompt, and cannot be configured away. A connector's server is built only by
   `createConnectorServer` in `shared/connector-server.ts`: it picks the upstream server for the
   gateway and the dual-era layer server standalone, and a test fails any other construction.
2. **No plaintext credentials in code.** They come from `process.env` at startup. Never call a Vault
   API — the connector process has no Vault access by design.
3. **`setConnectorMode` has exactly one caller.** The mode comes from the entry point. A second
   caller could re-gate a connector mid-process; the consent audit enforces this statically.
4. **Platform equality.** Windows, macOS and Linux are equally supported. CI runs all three.
5. **No `any`.** Use `unknown` for external data. TypeScript strict mode is non-negotiable.
6. **AGPL-3.0-only, and `NOTICE` is preserved.** Do not change licence fields.

## Layout

```
connectors/<id>/src/server.ts   the entry point — its presence is what defines a connector
connectors/<id>/src/tools.ts    the tool surface: one exported register<Name>Tools()
connectors/<id>/src/tools/      a large surface's registration parts, one module per resource
shared/                         kits every connector imports by relative path (../../../shared/…)
standalone/                     the `nimbus-connector` launcher (the package bin)
scripts/                        repo tooling + its tests
docs/                           all repo-level documentation
```

Connectors live under `connectors/`, not at the root. Note the import depth from a connector source
file: `../../../shared/…`. A test file at the connector root rather than in `src/` uses `../../`.

**`server.ts` is a bootstrap and nothing else** — read env, build clients, call
`register<Name>Tools(…)`, connect. This is structural, not stylistic: a module that registers at
module scope cannot be imported by a test (importing it opens a real stdio transport), so its whole
tool surface is unreachable and it drops out of the connector contract test. A connector that must
register from `server.ts` guards the bootstrap with `if (import.meta.main)` and exports the
registrar plus `startConnector()`, which is how the gateway's bundled registry and the launcher
start it — `audit:connector-entrypoints` fails a guarded entry point without it. Ten do.

The entry points themselves are booted by `scripts/connector-boot.test.ts`: imported in gateway
mode with stdin and stdout swapped for in-memory streams (`bootOverStubbedStdio` in the tools
harness), then asked over MCP for their name and tools. An unguarded entry point evaluates only on
its FIRST import in a process, so no other test file may import one — a second import is a cached
no-op and that boot fails at an unanswered `initialize`. A test that needs a live connector uses a
guarded one, whose `startConnector()` builds a fresh server on every call.

Before hand-rolling plumbing, check the kits — `env-json-api.ts` (env-token JSON GET),
`collection-tool-kit.ts` (the list/get/search triple), `cli-json-kit.ts` (spawn a CLI, parse JSON,
and guard every argv value with `cliArg`, or `awsCliArg` / `azCliArg` for the two CLIs that read a
value from a file), `imapflow-adapter.ts` (IMAP/SMTP), `json-reply.ts` (is this an object, the list
under a key, a text or nothing). The full set is listed in
[`docs/architecture.md`](./docs/architecture.md#how-a-connector-is-built).

## Commands

| Command | What it does |
| --- | --- |
| `bun run check` | Every gate, in order. **Run this before pushing.** |
| `bun run lint` / `lint:fix` | Biome. |
| `bun run typecheck` | One `tsc` pass over the connector (including a connector's own `scripts/`), `shared/`, `standalone/` and `scripts/` sources. Test files (`*.test.ts`) are excluded, so nothing type-checks them. |
| `bun run audit:connector-consent` | The structural consent gate. |
| `bun run audit:connector-deps` | Every runtime dependency is on the pure-JavaScript allow-list. |
| `bun run audit:connector-entrypoints` | A `server.ts` guarded by `import.meta.main` exports `startConnector()`. |
| `bun run audit:tool-names` | Every `*_TOOL_NAMES` matches what the connector registers, order included; fails on one it cannot compare. |
| `bun run sync:tool-names` | Rewrites the stale ones. Run after adding or renaming a tool. |
| `bun test` | Full suite (5,800+ tests). |
| `bun run test:coverage` | The suite plus `coverage/lcov.info`, which the SonarQube Cloud workflow uploads. |
| `bun run test:sandbox` | Opt-in, in neither `check` nor CI: the 91 connector sandbox tests, which open **real** connections to vendor hosts, plus the live tests some of them hold (reads or writes on a real account), which run only when their variables are set. |

Dependencies are updated by hand, in periodic bulk PRs; Dependabot opens none here (its alerts stay
on). The procedure, and the traps it has to avoid, are in
[CONTRIBUTING § Updating dependencies](./CONTRIBUTING.md#updating-dependencies).

## Traps that have already cost time here

- **A green audit can mean an empty scan.** `audit:connector-consent` reports `ok` both when nothing
  is wrong and when it discovered zero connectors, and it prints no count. The count is pinned at 107
  by `scripts/connector-gates.test.ts`, so `bun test` is the proof — never the `ok` — and adding a
  connector means raising that number on purpose. The same trap has a second form in tests: the
  connector contract test asserts it discovered more than 40 surfaces, and a per-connector
  assertion that finds nothing to assert must FAIL rather than pass. Deleting Stripe's auth header
  went undetected until the contract gained "this connector demands a credential at all".
- **The consent audit is per connector, not per tool.** It passes a connector that routes at least
  one write through `createWriteToolRegistrar`, and the launcher then counts that connector
  hardened, so a mutating tool registered through the READ registrar beside gated ones is invisible
  to both. Four were found that way in October 2026 — `aws_ec2_instance_stop`/`_start`,
  `slack_message_post_dm`, `teams_message_post_chat` — offered to every client, including ones that
  cannot prompt, with no consent gate, scope check or budget. Check every new tool's registrar by
  hand.
- **A URL in a tool argument is the model's choice.** A next-page link a tool takes back must reach
  the network only through `resolveUrlWithBase` (`shared/fetch-bearer-json.ts`), which refuses
  another origin before the credential is sent. `bitbucket` fetched its `page` argument as given
  until October 2026: a read tool, so no consent prompt, that would have sent the username and app
  password to any host the model named. The Graph connectors (`outlook`, `onedrive`, `teams`)
  already resolved their `nextLink` that way.
- **A CLI argument is also the model's choice, and "no shell" did not make it inert.** Until
  October 2026 a leading `-` was the only thing refused, and only where `cliArg` was used: azure,
  aws and iac checked nothing, and kubectl and gcloud took pod, deployment, service and cluster
  names as unchecked positionals, where `--kubeconfig=<path>` is a flag. `aws` reads a `file://`
  value from disk and `az` an `@` one, so a read tool could send a local file to the cloud API,
  where an error could quote it back. And on Windows `az` and `gcloud` are `.cmd` files, which
  `cmd.exe` parses a second time: `x&echo` ran `echo`, `%VAR%` expanded even inside quotes. Every
  caller value that reaches a CLI now goes through a schema from `cli-json-kit.ts`, and
  `nimbus-spawn.ts` — the only file allowed to spawn — refuses `cmd.exe` metacharacters for a
  program that may be a batch file, judged by the file found first on `PATH`, looked up as Bun
  looks it up, not by its name. The first version of that check counted a batch file anywhere on
  `PATH`, and refused a template body for an `aws.exe` that came first. A document is never an
  argument: a CloudFormation template reaches `aws` as a file. And `nimbus-spawn.ts` spells the
  search path `PATH` on Windows, since Bun resolves a bare name through no other spelling: under the
  `Path` a PowerShell-launched process has, `az` and `gcloud` failed to start with ENOENT.
  `scripts/cli-argument-guards.test.ts` fails an argument whose schema lets a hostile value
  through, even when the handler refuses it later.
- **Line endings are load-bearing.** `.gitattributes` normalises to LF. The consent audit's
  write-registration check is an exact string match, and a CRLF checkout left a trailing carriage
  return that made it report two correctly-hardened connectors as declaring ungated writes.
- **Do not name `nimbus-mcp`.** It belongs to an unrelated third party on npm and was shipped in two
  releases as an `npx` instruction. The bin is `nimbus-connector`. Run `npm view <name>` before
  documenting any install command.
- **Test what the code guarantees, not where files sit.** A test pinning a connector entry to
  `mcp-connectors/<id>/…` was the only thing that broke when the tree moved, though the resolver was
  already layout-independent.
- **A substring match on a relative path lies.** `../../../shared/` contains `../../shared/`, so a
  grep for the old depth "finds" every corrected import. Anchor on the opening quote.
- **`private: true` on every per-connector `package.json`** is a structural guard against accidental
  publishing, asserted by a test. The real dependency set lives only in the root manifest.
- **A test that reads a connector's source by path breaks when the source moves.** `github`'s
  write-declaration test read `server.ts` and failed the moment the registrations moved to
  `tools.ts`, though every declaration it checks was unchanged. Read both, as the launcher's
  eligibility check already did — and prefer asserting behaviour over file contents.
- **`bun test` does not see your own credentials.** `scripts/test-preload.ts` (from `bunfig.toml`)
  removes every `NIMBUS_` variable and every variable a connector's source names, and gives each test
  process its own temp directory. A developer's real `JIRA_` variables had made the contract test
  fail, and parallel processes had found each other's temp files. A test that needs a variable sets
  it itself.
- **Do not put backslashes in a Bash heredoc here.** They arrive mangled: a `\b` written into a
  regex through one landed in `connector-tool-contract.test.ts` as a literal `0x08`, so
  `/\b(?:is not set)\b/` silently matched nothing and every credential assertion passed
  vacuously. Use the Write/Edit tools for anything containing an escape.

## Relationship to the gateway

This repo holds the **MCP tool surface**. The gateway's per-connector **sync and indexing**
intelligence stays in the Nimbus monorepo. Adding a connector touches both repos.
