# Semgrep Connector

## What this is

First-party Nimbus MCP connector for Semgrep AppSec Platform. Indexes
the user's open Semgrep **findings** (SAST rule matches across all
configured projects) as `semgrep:finding` items in the local index and
exposes three read tools (`semgrep_list`, `semgrep_get`, `semgrep_search`)
and one consent-gated write tool (`semgrep_finding_triage`) to the Nimbus agent.

## Install

Bundled with Nimbus — no separate install required.

## Quickstart

```bash
nimbus vault set semgrep.token <your-semgrep-pat>
nimbus vault set semgrep.deployment_slug <your-deployment-slug>
nimbus ask "Show me critical Semgrep findings opened this week."
```

The Gateway injects `semgrep.token` as `SEMGREP_TOKEN` and
`semgrep.deployment_slug` as `SEMGREP_DEPLOYMENT_SLUG` at spawn time;
the connector itself never touches the vault. The gateway-side
syncable (`packages/gateway/src/connectors/semgrep-sync.ts`) walks
`GET /api/v1/deployments → /api/v1/deployments/<slug>/findings` (paged
100/page, capped 20 pages per cycle) and upserts each open finding
with metadata
`{ severity, confidence, rule_name, rule_message, categories,
file_path, line, end_line, column, repository, branch, triage_state,
status, created_at, relevant_since, line_of_code_url }`.

Tools exposed:

| Tool                     | Purpose                                                                     |
| ------------------------ | --------------------------------------------------------------------------- |
| `semgrep_list`           | List deployments (no filters), or findings under the configured slug.       |
| `semgrep_get`            | Fetch one finding by id (`issue_type` sast or sca), within the first 30000. |
| `semgrep_search`         | Substring search across rule name, message, file path, repository.          |
| `semgrep_finding_triage` | Set a finding's triage state (write; needs approval).                       |

The three read tools change nothing. The findings list has no `ids` filter, so
`semgrep_get` pages `findings?issue_type=<t>&page_size=3000` for up to 10 pages
(the first 30000 findings) until the id matches, and throws "not found" past that
bound. `findingId` is a positive integer or a string of digits below 2^53; `"00102"`
reads id 102.

### `semgrep_finding_triage` (write)

`POST /api/v1/deployments/<slug>/triage` with `state` (`ignored`, `reviewing`,
`fixing` or `reopened`), an optional `reason` (only with `ignored`:
`acceptable_risk`, `false_positive`, `no_time`, `no_triage_reason`, `duplicate`),
an optional `note` (1 to 3000 characters) and `issue_type` (`sast` by default, or
`sca`; `secrets` is not offered).

- **Token:** the same Web API token the reads use. A 403 means it lacks Web API access.
- **Reach:** Semgrep triages every finding with the same fingerprint on other branches too.
- **Reversing:** `reopened` undoes `ignored` through the same tool, but it is not
  `untriaged`: Semgrep's detailed state may differ after a reversal. The exact prior
  state (`status`, `triage_state`, `triage_reason`, `triage_comment`) is recorded in the
  audit pre-state.
- **Standalone:** set `NIMBUS_MCP_SEMGREP_WRITE_SCOPE` to `finding:<id>` terms; the call
  asks a human first. In the gateway the executor's approval gate applies instead.

## See also

- [Nimbus Connectors Overview](https://nimbus-agent.dev/user-guide/connectors/)
- [Nimbus Architecture Overview](https://nimbus-agent.dev/architecture-overview/)
- [HITL and Safety](https://nimbus-agent.dev/user-guide/hitl-and-safety/)

## License

AGPL-3.0
