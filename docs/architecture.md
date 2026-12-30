# Architecture

## Repository layout

```
.
├── README.md               the only README at the root
├── CLAUDE.md               working agreement for AI agents in this repo
├── LICENSE  NOTICE         AGPL-3.0-only, and the security tiering
├── package.json            the single published package: @nimbus-dev/connectors
├── biome.json              formatter + linter
├── tsconfig.base.json      strict compiler options, shared by every tsconfig
├── tsconfig.json           one typecheck pass over the whole repo
├── connectors/             108 connectors, one directory each
│   └── <id>/
│       ├── README.md               that connector's tools, credentials, scopes
│       ├── nimbus.extension.json   manifest: permissions, hitlRequired, sync interval
│       ├── package.json            per-connector metadata (not published; see below)
│       ├── tsconfig.json
│       └── src/
│           ├── server.ts           the entry point, and the only required file
│           ├── tools.ts            the tool surface, as an exported register…Tools()
│           ├── tools/              a large surface's registration parts, one per resource
│           └── …                   search filters, transport adapters, pure logic
├── shared/                 helpers every connector imports by relative path
├── standalone/             the `nimbus-connector` launcher (the package `bin`)
├── scripts/                repo tooling and its tests
└── docs/                   this directory
```

The connectors sit under `connectors/` rather than at the root. They were at the root when the tree
was first extracted from the Nimbus monorepo, which put **107 entries** at the top level and buried
`README.md`, `package.json` and `scripts/` among them.

### One package, not 108

Everything here publishes as a single npm package, `@nimbus-dev/connectors`. The alternative — a
package per connector — was rejected because it means 108 releases per change to `shared/`, and it
forces `shared/` to become a versioned dependency of the connector source files that currently
import it by relative path.

The per-connector `package.json` files are kept for their metadata but are **not published** and are
not workspace members. Their `dependencies` are informational; the real dependency set is declared
once, at the root. A test asserts every one of them stays `private: true`, so none can be published
by accident.

## How a connector is built

A connector is an MCP server over stdio. `src/server.ts` is the entry point and the only file the
launcher requires; everything else is that connector's own decomposition.

### The entry point is a bootstrap, and nothing else

`server.ts` reads the environment, builds the clients, calls one exported
`register<Name>Tools(…)`, and connects the transport. Everything it registers lives in `tools.ts`.

A large tool surface is divided by resource (issues, pull requests, pipelines, files…). Each part is
a function that takes the connector's registrars and lives in its own module under `src/tools/`;
`register<Name>Tools()` stays in `tools.ts` and calls the parts in the order the tools are listed.
That order is part of the wire surface. The launcher, the consent audit and the write-scope tests
read every source file under `src/`, so a write registered in a part is seen like any other.

This is not a style preference. A module that constructs its clients and registers its tools at
module scope **cannot be imported by a test** — importing it opens a real stdio transport, and in
the mail connectors' case a real IMAP socket. While the tool surfaces lived in `server.ts`, 87 of
them were unreachable from any test, which is most of what the coverage number was measuring. The
same shape also hid the transport adapters from review: `imap`, `protonmail` and `apple` each
carried a copy of the same imapflow client, and only one of the three closed the connection when
the mailbox lock failed.

If a connector genuinely needs to register from `server.ts`, guard the bootstrap behind
`if (import.meta.main)` and export the registrar plus `startConnector()`. The guard is false under
an import, so the gateway's bundled registry and the launcher start such a connector by calling
`startConnector()` — without it the import starts nothing and the process exits 0 in silence.
Ten connectors do this and are covered the same way.

Four layers sit under it:

**`shared/` — the kits.** Tool registration (`mcp-tool-kit.ts`, `rest-tool-kit.ts`,
`mcp-search-tool.ts`, `cursor-list-tool.ts`, `collection-tool-kit.ts`), transport helpers
(`fetch-bearer-json.ts`, `fetch-json-text.ts`, `env-json-api.ts`, `atlassian-json-fetch.ts`,
`join-api-path.ts`, `run-cli-json.ts`, `cli-json-kit.ts`, `imapflow-adapter.ts`, `graphql-json.ts`,
`github-rest.ts`, `cloud-rest.ts`), the readers for a vendor's reply (`json-reply.ts`), and the
search-filter primitives. A connector composes these rather than hand-rolling HTTP and tool plumbing.

Four of these exist because the hand-rolled versions had multiplied:

| Kit | Replaces |
| --- | --- |
| `env-json-api.ts` | The `apiToken()` / `authHeader()` / `<x>Get(path)` triple, written out identically in 31 connectors. |
| `collection-tool-kit.ts` | The `<prefix>_list` / `_get` / `_search` triple over one collection. |
| `cli-json-kit.ts` | The spawn-CLI-and-parse-JSON wrapper, plus the `cliArg` argv-injection guard, in the five CLI-backed connectors. Every caller-supplied value that reaches a CLI, in all eleven connectors that spawn one, now passes one of its argument schemas. |
| `imapflow-adapter.ts` | The imapflow client and nodemailer mailer, one copy each in `imap`, `protonmail` and `apple`. |

One more kit defines a shape rather than replacing copies: `cost-kit.ts` holds the cost row, the
recommendation and the budget every cost connector returns (`vantage`, `kubecost`, `opencost`, `aws`,
and each cost platform added after them), with the number and date readers they build them with, so an agent reads
spend from every vendor the same way. The Nimbus gateway keys its indexed cost series on the group
names and values these rows carry, so `scripts/cost-shape-golden.test.ts` reruns the Vantage and
Kubernetes conversions over the raw replies in `scripts/cost-shape-golden.json` and fails any change
to their output: such a change moves a user's stored cost history and needs a gateway migration, not
a regenerated golden.

A kit is worth adding when the copies have started to diverge, not merely when there are several of
them. The `cliArg` guard is the clearest case: it is a security control, and a security control in
five hand-written copies is one that can be strengthened in four of them.

**`shared/consent-kit.ts` — the write path.** Every mutating tool is registered through
`createWriteToolRegistrar`, never with the raw MCP registration call. That registrar is what
enforces consent, the write-scope allow-list and the mutation budget, and it is why those properties
hold regardless of how a connector is written. `shared/write-scope.ts`, `shared/write-budget.ts` and
`shared/audit-chain.ts` back it.

**`shared/connector-server.ts` — the one place a server is built.** A connector's entry point calls
`createConnectorServer(info)` (directly, or through `runReadOnlyMcpConnector`) and never constructs a
server itself. Which server it gets depends on who started the process. For the Nimbus gateway it is
the upstream MCP SDK's server on the `initialize` handshake, unchanged: the gateway is the only client
and approves writes itself. Standalone it is the layer server (`shared/layer-server.ts`), built on
the MCP server layer of `@nimbus-dev/sdk`, which answers a client of MCP revision 2026-07-28 and a
client that opens with `initialize` from one process. The layer server offers the registration
surface connectors already used, checks arguments against each tool's zod shape before the tool
runs, and passes a tool's own error text on to the client as the upstream server did, after
`shared/error-text.ts` has removed any credential or local path the text picked up
([SECURITY](../SECURITY.md)).
`scripts/connector-server-chokepoint.test.ts` fails any other shipped file that imports an upstream
server module or constructs either server.

**Standalone consent, step by step.** A write tool is listed only to a client that declared it can
prompt a person, and only while write budget is left; it is always callable, so a call from a client
that was never listed it is refused and recorded rather than answered as an unknown tool. A first
call runs the refusals no consent can lift (`refuseBefore`, scope, the client's capability, the
budget), records `requested`, and asks: an input request carrying the verbatim operation, plus a
state sealed under a per-process key over a single-use nonce, the tool name, a digest of the exact
arguments and a five-minute expiry. The retry is believed only once that state has opened and its
nonce has been taken, in one synchronous step; a state that does not open is a protocol error that
runs nothing and records nothing. Then the answer, the budget again (spent in the same step it is
checked), the pre-state capture and the write. A client that opens with `initialize` reaches the
same code: the layer sends it the older `elicitation/create` request and runs the handler again
with its answer, and a cancelled or unanswered prompt arrives as a cancel answer.

**The prepare class.** A write bound to state the owner approves is preceded by a prepare tool the
gateway calls before the approval prompt: a commit is bound to the branch head it was prepared
against (`github_commit_prepare`, `gitlab_commit_prepare`), a Terraform apply or destroy to the
hash of a saved plan (`iac_terraform_plan`, `iac_terraform_destroy_plan`, `iac_terraform_plan_refresh_only`; `iac_terraform_show_json`
renders a saved plan for the preview), a CloudFormation deploy to a change set whose name carries
the template's sha256 (`iac_cloudformation_changeset_create`), and a Kubernetes apply to the hash of
the manifest, context and namespace a server-side dry run and a built-in diff were shown for (`k8s_manifest_plan`; the apply re-runs the plan and refuses if the diff changed). Those tools register through `createPrepareToolRegistrar`, never `reg` and never the write
registrar, and only under a name listed in `shared/prepare-tool-ids.ts` (`PREPARE_TOOL_IDS`, one
literal list the gateway reads as text; the registrar throws for any other name). Standalone, a
prepare tool is registered for every client, needs the same write scope as the writes it serves,
audits an in-scope run as `prepared`, prompts no one and spends no write budget; in the gateway the
executor's prepare step is the gate. `audit:connector-consent` fails a listed id registered through
anything else, and `shared/prepare-tool-ids.test.ts` requires each to be registered exactly once.

The audit chain links each entry to the line before it, so it is only as good as its appends are
ordered, and appends do arrive together: the SDK runs tool calls concurrently, and every connector a
client starts may share one `NIMBUS_MCP_AUDIT_LOG`. `audit-chain.ts` therefore serialises them
twice — per log within a process, and across processes through an `O_EXCL` lock file beside the
log, its symlinks resolved — and fails closed: an append that cannot take the lock, read the log or
link to its last line writes nothing, and the registrar runs no write whose `requested` and
`accepted` entries did not land. A lock records its holder's pid and the pid space it belongs to —
on Linux the kernel's boot id and the PID namespace, elsewhere the platform — and a holder is
judged gone from its pid only within that pid space; any other lock is judged by its age. The
lock's file operations can be injected through its options, which is how the tests reproduce the
failures WSL's `/mnt` drives produce. [Configuration](./configuration.md#the-audit-log) has the
operator's side, and the lock's bounds.

**`shared/connector-mode.ts` — gateway versus standalone.** A connector behaves differently when the
Nimbus gateway hosts it (the gateway owns consent) than when it runs standalone (the client owns
consent). The mode is set once, by the entry point. `setConnectorMode` may only be named by
`shared/connector-mode.ts` itself — enforced by `scripts/check-connector-consent.ts`, because a
second caller could re-gate a connector mid-process.

**`shared/nimbus-spawn.ts` — the spawn path.** The only file in the package that starts a process,
held to that by `scripts/spawn-chokepoint.test.ts`, which parses every shipped source file with
Bun's transpiler and fails any other that imports `child_process`, `cluster`, `bun` or `bun:ffi` in
any form, or refers to the `Bun` global at all. The eleven connectors that drive a CLI reach it
directly or through `run-cli-json.ts` and `cli-json-kit.ts`, and a tool argument is checked twice on
the way:

- **At the tool's schema.** Every caller-supplied value that reaches a CLI passes one of
  `cli-json-kit.ts`'s argument schemas: `cliArg` refuses a value the CLI would read as a flag, a
  control character and anything over 1024 characters; `awsCliArg` and `azCliArg` add the values
  `aws` and `az` would replace by a file's contents (`file://`, `fileb://`, `http(s)://` and `@=`;
  a leading `@` and `=@`). A document is never an argument: a CloudFormation template reaches
  `aws` as a file the tool writes and removes. The refusal is the schema's, so it comes before a
  consent prompt, a scope check or a spawn. `scripts/cli-argument-guards.test.ts` sweeps
  every tool of every connector that spawns, learns which argument reaches which CLI, and fails
  one whose schema lets through a value that CLI would misread.
- **At the spawn.** On Windows `az` and `gcloud` are batch files, and `cmd.exe` parses a batch
  file's command line a second time, so `windows-batch-args.ts` refuses an argument holding
  `% ! " & | < > ^ ( )` or a control character whenever the program may be a `.cmd` or `.bat`.
  That is decided by looking the name up on `PATH` the way Bun does, never from the name alone,
  so the file found first decides: an `aws.exe` found before any `aws.cmd` is unaffected. Where
  Bun could change without notice the lookup leans toward refusing — it reads `PATH` in every
  spelling, though Bun reads only `PATH`, and a batch file beside an `.exe` in the first directory
  holding the name counts — and a Windows-only test holds it to what Bun's own lookup does. The
  spawn also respells the search path `PATH` on Windows, where a variable's name is
  case-insensitive: under the `Path` a PowerShell-launched process has, Bun found no `az.cmd` and
  the call failed with ENOENT. The CLI's input is a pipe that is closed at once, never the null
  device: a process inside the gateway's sandbox may not open `NUL` on some Windows versions (seen
  on 10.0.26100), and then no CLI started. A CLI that opens `NUL` itself still fails there.

## The gates

All run by CI on Ubuntu, macOS and Windows:

| Command | What it establishes |
| --- | --- |
| `bun run lint` | Biome formatting and lint rules, including `noExplicitAny`. |
| `bun run typecheck` | One `tsc` pass over all 108 connectors (their `src/` and any `scripts/`) plus `shared/`, `standalone/` and `scripts/`. Test files (`*.test.ts`) are excluded, so no gate type-checks them. |
| `bun run audit:connector-consent` | No connector declares a mutating tool without routing it through the consent kit, none registers a write tool that its manifest does not declare, and nothing outside `shared/connector-mode.ts` names the mode setter. |
| `bun run audit:connector-deps` | No connector pulls in a dependency the bundled gateway binary cannot carry. |
| `bun run audit:connector-entrypoints` | Every `server.ts` that guards its startup with `import.meta.main` exports `startConnector()`, so the bundled registry can start it. |
| `bun run audit:tool-names` | Every `*_TOOL_NAMES` export matches what its connector actually registers, order included, and says how many it compared. A list it cannot compare is a failure, never a skip. `bun run sync:tool-names` rewrites the stale ones that are written out as plain strings; it names a derived one, which is corrected by hand. |
| `bun test` | The suite, 5,800+ tests. |

`bun run check` runs them all in order.

`bun run test:sandbox` is deliberately not among them. It runs the per-connector
`test/sandbox.test.ts` files, which open real connections to each connector's first declared
network host, so it is an explicit opt-in and runs in no workflow. Some of those files
also hold live tests of the connector's reads or writes on a real account; a write test touches
only a throwaway resource the owner creates and names by environment variable; each is skipped, naming
the missing variables, unless every one is set (the gate is `scripts/sandbox-live-env.ts`). Each
test file says which variables it needs and what it changes.

### The connector contract

`scripts/connector-tool-contract.test.ts` asserts a handful of properties against **every** connector
that exports a `register…Tools`, discovered from the tree rather than listed, so a connector added
tomorrow is covered the day it lands and cannot quietly opt out. Two of them are security
properties no per-connector test was checking:

- a tool whose credential is missing must **refuse before it sends anything** — a connector that
  fetches first and authenticates second leaks the request to the upstream API on every
  misconfigured install (the annotated `KEYLESS` map in
  `scripts/connector-tool-contract/exceptions.ts` holds the connectors whose service may run
  without a credential, `prefect`, `opencost` and `kubecost`; they still refuse without their URL);
- a connector must **demand a credential at all**, and must carry it into the request it makes.
  Verified by mutation: deleting Stripe's auth header is caught here and nowhere else.

Arguments come from `scripts/tool-arg-fixture.ts`, which derives the smallest object each tool's own
Zod schema accepts, so a schema change cannot silently leave a fixture stale.

The entry points are covered the same way by `scripts/connector-boot.test.ts`, which boots every
`server.ts` as the gateway does — in gateway mode, with only stdin and stdout swapped for in-memory
streams — and asserts over MCP that it is named `nimbus-<id>` and serves exactly the tools its
registrar registers.

The consent audit is the structural one. It identifies a connector by asking whether the directory
has `src/server.ts`, not by skipping known non-connector names — a blocklist had already produced a
fabricated finding once, when a `node_modules` directory appeared beside the connectors and was read
as one.

## Platform equality

Windows, macOS and Linux are equally supported, which is a Nimbus non-negotiable rather than a
preference. CI runs the same command on all three. Build paths with `path.join`, never a hardcoded
separator, and be aware that a test asserting Windows-shaped paths will pass locally on Windows and
fail on the other two legs.

The repository enforces LF line endings through `.gitattributes`. This is load-bearing, not
cosmetic: the consent audit's write-registration check is an exact string match, and a CRLF checkout
left a trailing carriage return that made it report two correctly-hardened connectors as declaring
ungated writes.

## Relationship to the Nimbus gateway

This repository holds the **MCP tool surface** — the part that is useful without a gateway. The
gateway's per-connector **sync and indexing** intelligence stays in
[nimbus-agent/Nimbus](https://github.com/nimbus-agent/Nimbus). Adding a connector therefore touches
both repositories.

What the gateway adds, and what no published package can supply, is in [`NOTICE`](../NOTICE): the
process sandbox, OS-keychain credential storage, the egress ledger and owner-controlled consent.
