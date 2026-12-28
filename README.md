# Nimbus MCP Servers

Standalone, MCP-standard [**Nimbus**](https://github.com/nimbus-agent/Nimbus) connectors — usable by
**any** MCP client (Claude Code, Cursor, Claude Desktop, …), not just the Nimbus gateway.

All **107** connectors ship in one package, `@nimbus-dev/connectors`, each runnable standalone over
stdio with credentials supplied from the environment.

## Quick start

1. Install [Bun](https://bun.sh) 1.2 or newer. The package ships TypeScript and its
   `nimbus-connector` bin runs under Bun, so without it a client only reports that the server failed
   to start (`'bun': No such file or directory`).
2. Put the credential in a variable, so that it does not land in your shell history. In bash or zsh,
   run this, paste the token and press Enter (nothing is shown):

   ```bash
   read -rs GITHUB_PAT
   ```

   In PowerShell, run `$GITHUB_PAT = Read-Host` instead, which does show what you paste.
3. Add a connector to your client. For Claude Code:

   ```bash
   claude mcp add --scope user nimbus-github --env "GITHUB_PAT=$GITHUB_PAT" -- npx -y @nimbus-dev/connectors github
   ```

   For Codex:

   ```bash
   codex mcp add nimbus-github --env "GITHUB_PAT=$GITHUB_PAT" -- npx -y @nimbus-dev/connectors github
   ```

   Either way the client keeps the token in plaintext in its own configuration file. Cursor, Claude
   Desktop and most other clients take the JSON under [Configuration](#configuration).
4. Ask your agent something that connector can read, such as "list my open pull requests".

To see every connector id:

```bash
npx -y @nimbus-dev/connectors --list
```

## What you get, and what you do not

Run standalone, a connector gives you:

- **Consent before every mutation.** A write tool asks your MCP client to put the exact operation and
  parameters in front of you, and does nothing unless you approve.
- **A write-scope allow-list**, enforced by the server and unreachable by the model.
- **A mutation budget** per session, which caps a runaway agent loop.
- **A local, hash-chained, append-only audit log**, when `NIMBUS_MCP_AUDIT_LOG` is set — one file
  can serve every connector you run, within the bounds
  [Configuration](./docs/configuration.md#the-audit-log) lists.

It does **not** give you the process sandbox, OS-keychain credential storage, the egress ledger, or
owner-controlled consent. Those are properties of the Nimbus gateway and no published package can
supply them. [`NOTICE`](./NOTICE) states the tiering that notice asks you to preserve.

## Writes depend on your client

Reads work everywhere. **Writes require your client to implement the MCP `elicitation` capability**,
because that is the only way a server can put a consent prompt in front of you. Without it, write
tools are **not listed** rather than offered ungated, and a call that names one anyway is refused
and recorded. That is deliberate, not a defect: a tool the model is not shown is one it has no
reason to call, and one it cannot run without a human.

A standalone connector answers both MCP protocol eras: a client of revision `2026-07-28` and a
client that opens with `initialize` (`2025-11-25` and the three revisions before it).

**Claude Desktop does not implement elicitation today**, so you get reads only there. Claude Code and
Cursor do, per their vendor docs.

Checking your own client takes one query: ask it to list the connector's tools. If the write tools are
absent, your client does not implement elicitation.

Each tool also says which kind it is, in the `annotations` a client reads from `tools/list`: a read
carries `readOnlyHint: true`, a write `readOnlyHint: false`, and a write that cannot be undone
`destructiveHint: true` as well. Two kinds of tool ask for no consent and still carry
`readOnlyHint: false`. The tools that prepare a write (a Terraform plan, for example) can leave a plan
or a change set behind; the write scope limits them. `iac_pulumi_preview` runs the program in the
folder it is given, and the write scope does not limit it. A client that approves read-only tools on its own can go by that.
A write still asks for your consent every time, whatever your client does with the hint.

Full matrix, versions tested, and the provenance of each claim:
[Client support](./docs/client-support.md).

## Configuration

```json
{
  "mcpServers": {
    "nimbus-github": {
      "command": "npx",
      "args": ["-y", "@nimbus-dev/connectors", "github"],
      "env": {
        "GITHUB_PAT": "ghp_...",
        "NIMBUS_MCP_GITHUB_WRITE_SCOPE": "repo:acme/api",
        "NIMBUS_MCP_AUDIT_LOG": "/absolute/path/to/nimbus-mcp-audit.jsonl"
      }
    }
  }
}
```

Credentials come from the environment. There is no Vault outside the gateway, so whoever writes this
config holds the secret. Every variable, and the three behaviours that look like bugs and are not,
are in [Configuration](./docs/configuration.md).

Each connector has its own README at `connectors/<id>/README.md`, listing its tools; the files ship in
the package, so they are in `node_modules/@nimbus-dev/connectors/` after an install. Most show the
gateway's own commands (`nimbus connector auth <id>`); standalone, set the environment variables they
name instead, in a `Standalone` section where the gateway text does not name them. A tool called without its credential refuses before sending anything,
with an error naming the variable to set (`GITHUB_PAT is not set`). Those that drive a CLI (`aws`,
`gcp`, `athena` and `kubernetes` among them) use that tool's own credentials and configuration instead;
`azure`'s cost tools also take a service principal from `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
`AZURE_CLIENT_SECRET`, and `gcp`'s a service account key file named by `GOOGLE_APPLICATION_CREDENTIALS`.

## Documentation

| Page | Read it when |
| --- | --- |
| [Architecture](./docs/architecture.md) | You want the layout, or how a connector is put together. |
| [Client support](./docs/client-support.md) | Write tools are missing, or you need to know if your client can approve a mutation. |
| [Configuration](./docs/configuration.md) | You are wiring a connector into a client. |
| [Standalone launcher](./docs/standalone-launcher.md) | You want `nimbus-connector`: eligibility, exit codes, refusals. |
| [Adding a connector](./docs/adding-a-connector.md) | You are writing or changing a connector. |
| [Publishing](./docs/publishing.md) | You are cutting a release. |
| [Roadmap](./ROADMAP.md) | You want to know what is planned for the connectors. |

## Development

```bash
bun install
bun run check   # lint, typecheck, the four connector audits, full suite
```

CI runs the same gates on Ubuntu, macOS and Windows — platform equality is a Nimbus
non-negotiable.

See [CONTRIBUTING](./CONTRIBUTING.md) before opening a PR, and
[SECURITY](./SECURITY.md) before reporting a vulnerability — it states what this package does and
does **not** claim, which is the difference between a security report and a documentation question.

## Relationship to the Nimbus monorepo

The connectors are developed here and consumed by the gateway from npm. The gateway's per-connector
**sync and indexing** intelligence stays in
[nimbus-agent/Nimbus](https://github.com/nimbus-agent/Nimbus) — this repo holds the MCP tool surface,
which is the part that is useful without a gateway. Adding a connector therefore touches both repos.

Not to be confused with [`nimbus-mcp`](https://github.com/nimbus-agent/nimbus-mcp), which exposes
your local Nimbus **index and agents** to an MCP client. This repo is the other direction: the
connectors that reach your tools.

## History

This repo was a scaffold from 2026-06-18 until the connectors landed. Its original README posed three
"decisions to make first" — share-vs-vendor-vs-fork, the credential model outside the Vault, and the
AGPL implications for downstream clients. All three were answered before the move: the connectors are
consent-gated standalone, credentials come from the environment, and `NOTICE` states the tiering. It
also proposed a package per connector; one package was chosen instead, because 107 packages means 107
releases and forces `shared/` to become a versioned dependency of every connector source file that
imports it by relative path.

## License

[AGPL-3.0-only](./LICENSE), and [`NOTICE`](./NOTICE) records the security tiering — please preserve
it. "Nimbus" is a trademark of the Nimbus project; this licence grants no trademark rights, and a
modified version that removes these protections must not be described as Nimbus-grade.
