# Configuration

Credentials come from the environment. **There is no Vault outside the Nimbus gateway**, so whoever
writes this config holds the secret in plaintext. That is the central trade-off of running a
connector standalone; see [`NOTICE`](../NOTICE).

## Client config

The shape is the same for Claude Code, Cursor and Claude Desktop. `npx` needs
[Bun](https://bun.sh) 1.2 or newer on the `PATH` the client launches it with: the package ships
TypeScript, and its `nimbus-connector` bin runs under Bun.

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

The write-scope and write-budget variables only take effect on a client that can show a consent
prompt: on a client without `elicitation` the write tools never register, so a valid value changes
nothing there — see [Client support](./client-support.md). Both are still read when a connector
that has write tools starts, though, so a malformed value stops that connector on every client,
its read tools included.

## The audit log

With `NIMBUS_MCP_AUDIT_LOG` set, each step of a write — `requested`, `accepted`, `declined`,
`refused`, `executed`, `failed` — is appended to that file as one line, linked by hash to the line
before it. One path can serve every connector you run, and the separate copies of a connector that
each client session starts: appends are serialised within a process, and across processes by a lock
file beside the log, `<path>.lock`. A path that is a symlink is followed first, so the lock sits
beside the file it points to. The directory holding the log must be writable, not only the file.

The log fails closed. A write runs only once its `requested` and `accepted` lines have been
appended, and one that cannot be recorded is refused: when the log's directory is missing, the log
cannot be read, its last line is not a complete entry, or its lock cannot be taken within 30
seconds. If recording fails after the tool has run, whether it succeeded or failed, the call
reports what the tool did as well, so it is not taken for a write that never started.

A lock left behind by a connector killed mid-append is taken over automatically: at once when its
process has exited and this connector can tell, otherwise once the lock is 10 seconds old. A
connector can tell only for a process on the same machine and, on Linux, in the same PID namespace.
A lock from a container or Flatpak sandbox with a PID namespace of its own, or from the other side
of WSL, waits out its 10 seconds, since a pid from there means nothing here. One writer at a time
takes a lock over, under a second lock, `<path>.lock.takeover`, that exists only while it does.

What the lock does not cover:

- **A writer stalled for more than 10 seconds** partway through an append has its lock taken over
  as abandoned. It checks that it still holds the lock just before it writes, so this can break the
  chain only when the takeover lands between that check and the write.
- **A second name for the log that is not a symlink** — a hard link, or a container mount of the
  log file alone rather than its directory — gives the writers using it a lock of their own. Mount
  the directory instead.
- **Several machines sharing one log** over a network share need distinct hostnames — on Windows
  and macOS the hostname is all that tells two machines apart — and clocks within 10 seconds of the
  file server's. Network filesystems are untested.
- **Windows and WSL processes writing one log on WSL's `/mnt` drives.** Those drives lose sight of
  a file for a moment while another process renames it. Measured with 4 Windows and 4 WSL writers,
  over 16,000 appends in 20 runs: every chain stayed intact, but 8 appends were reported as failed
  although their entry had been written, and in 5 runs a lock was left in place until it aged out,
  holding appends up for about 10 seconds. WSL writers alone ran cleanly there, 4,000 appends with
  none failed or held up. Give each side its own log.
- **Verifying the chain reads the log without the lock**, so a log that a connector is writing to
  can show a break at a line still being written. Verify a log nothing is writing to.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `NIMBUS_MCP_<SERVICE>_WRITE_SCOPE` | Comma-separated `kind:value` terms, e.g. `repo:acme/api`. **Unset authorises nothing** — it never means unrestricted. A term matches one target exactly: `repo:acme/api` does not cover `acme/api-secrets`. On Windows, a `dir:` term also matches the same folder written with other slashes, other case of the letters A to Z, or a trailing slash. The kinds a connector accepts are named in the warning it prints when the variable is unset, and a term of any other kind stops it at startup with the same list. |
| `NIMBUS_MCP_WRITE_BUDGET` | Maximum mutations per session. Caps a runaway agent loop, including one that sends its writes in parallel: a write whose prompt you approve after the budget has run out is still refused. Unset means the default, `10`. A value you set must be a whole number in plain digits, from `0`, which refuses every write, to `9007199254740991`; whitespace around it is ignored. Any other value stops a connector that has write tools at startup, with an error naming the variable: an empty or whitespace-only value, a sign as in `-1` or `+5`, a decimal point as in `2.5` or `10.0`, `1e3`, `0x10`, `ten`, `Infinity`, or a number above `9007199254740991`. It is never replaced by the default, which could be more than you meant. |
| `NIMBUS_MCP_AUDIT_LOG` | Absolute path for the hash-chained JSONL audit log. A relative path is refused when the connector starts (it would be read against whatever folder the client started the server in). Unset disables it, and it is the only durable record the connector keeps of its write calls. Each step of a write is also one line on the connector's stderr, naming the connector, the tool and the outcome but never the parameters. Whether that is kept is up to the client. The line follows the attempt to append the step's entry to this log, when one is set, and it is written when that attempt failed too: the line does not prove that the entry is there. |
| `NIMBUS_MCP_MAX_RESULT_BYTES` | Optional. The most one tool result may weigh, in UTF-8 bytes. Unset means 4194304 (4 MiB), the bound the Nimbus gateway puts on one tool result. A result over it is not sent: the tool answers with an error that says the tool ran, how large the result was, and to ask for less (a smaller limit or page, a filter, a narrower path). A result that is itself an error does not say the tool ran, since a refused write answers that way too: its message says to check whether the write happened. An error a tool throws is not measured. While it is unset, three tools that enforce a larger bound of their own keep it: `gdrive_file_download` (33 MiB), `onedrive_item_download` (12 MiB) and `iac_terraform_show_json` (9 MiB). A value you set holds for every tool. A value that is not plain digits, from `1024` to `9007199254740991`, stops the connector as it starts; no value switches the limit off. The limit protects your client, not the connector's memory: the upstream answer has been read whole by then. |
| `NIMBUS_CONNECTOR_SCRATCH_DIR` | Optional. An absolute directory under which connectors make their per-call private files, each in a 0700 directory of its own removed when the call ends: the `kubernetes` and `gcp` private kubeconfig (a 0600 copy of the file `KUBECONFIG` names), the `iac` CloudFormation template and the `kubernetes` manifest. Unset uses the system temp directory, except that on Windows under the gateway the template and manifest tools refuse: there the gateway must grant this directory. A relative value is refused. |
| `NIMBUS_IAC_PLAN_DIR` | Required by every `iac` Terraform tool: `iac_terraform_plan`, `iac_terraform_destroy_plan`, `iac_terraform_plan_refresh_only`, `iac_terraform_show_json`, `iac_terraform_apply`, `iac_terraform_destroy` and `iac_terraform_apply_refresh_only`. An absolute, existing, real directory (not a link). Each plan is written to a fresh `<dir>/<planId>/plan.tfplan`, `destroy.tfplan` for a destroy plan or `refresh.tfplan` for a refresh-only plan (`planId` random), and apply, destroy and show-json accept only a plan file whose real path lies inside it. Every one of them refuses, before running terraform, when it is unset, relative or not a real directory. |
| `GITHUB_API_BASE_URL` | Optional. Points the `github` and `github-actions` connectors at a GitHub Enterprise Server API, e.g. `https://ghe.example.com/api/v3`. Unset means `https://api.github.com`. Trailing slashes are ignored, and it is read on every call. `GITHUB_PAT` is then sent to that host, so set it only to a server you trust. The job log that `gha_run_log` downloads sits behind a redirect to separate storage; the token is sent to the API host only and never to the redirect target. |
| `JIRA_CLOUD_ID` | Optional. The Atlassian cloud id of the Jira site, used by the five `jira_ops_alert_*` tools (JSM Operations, `https://api.atlassian.com/jsm/ops/api/{cloudId}/v1`). It must be a UUID; anything else stops the tool before a request is made. Unset means the connector asks `{JIRA_BASE_URL}/_edge/tenant_info` once per process, with the same Basic credential and no redirect followed, and refuses the alert call if that fails. |
| _connector credentials_ | Per connector, e.g. `GITHUB_PAT`. They are listed in `connectors/<id>/README.md`; a tool called without its credential refuses with an error naming the variable. |

`<SERVICE>` is the connector id you launch, upper-cased, with each `-` written as `_`: `github`
reads `NIMBUS_MCP_GITHUB_WRITE_SCOPE` and `monte-carlo` reads `NIMBUS_MCP_MONTE_CARLO_WRITE_SCOPE`.
Scope kinds are per connector. `discord` accepts `channel:<channelId>`, the 17 to 20 digit snowflake
of the channel `discord_message_post` writes to, e.g. `NIMBUS_MCP_DISCORD_WRITE_SCOPE=channel:123456789012345678`.
`launchdarkly` accepts `flag:<projectKey>/<environmentKey>/<flagKey>`, `flagsmith` accepts
`flag:<environmentKey>/<featureId>` (the numeric feature id), `unleash` accepts
`flag:<projectId>/<environment>/<featureName>` and `split` accepts
`flag:<workspaceId>/<environment>/<splitName>` (the environment as the tool is called with it, id or
name), so one flag in one environment is one term. `vantage` accepts `workspace:<workspaceToken>`
for a budget create (the workspace it creates in, from the tool's `workspaceToken` or else
`VANTAGE_WORKSPACE_TOKEN`) and `budget:<budgetToken>` for a budget update or delete. `kubecost`
accepts `instance:<host>` for a budget create (the host of `KUBECOST_URL`, lower case, with its port
unless it is the scheme's default, e.g. `instance:kubecost.svc:9090`) and `budget:<budgetId>` for a
budget update or delete. `cloudzero` accepts `view:<viewId>` for a budget create (the view it is
built on), `budget:<budgetId>` for a budget update or delete (an update that moves the budget to
another view needs that `view:<viewId>` too), `insight:<insightId>` for an insight status change
and `recommendation:<recommendationId>` for a recommendation status change. `cloudhealth` accepts
`cloud:<AWS|AZURE|GCP>` for a budget create, `budget:<budgetId>` for a budget update or delete and
`tenant:<number>` for anomaly feedback (the customer number the anomaly's id starts with).
`flexera` accepts `org:<FLEXERA_ORG_ID>` for a budget create, `budget:<budgetId>` for a budget update
or delete and `recommendation:<recommendationId>` for a recommendation status change.
`datadog` accepts `site:<DD_SITE>` for
a budget create (`site:datadoghq.com` when `DD_SITE` is unset) and `budget:<budgetId>` for a budget
update or delete. `google-calendar` accepts `calendar:<calendarId>`, with `calendar:primary` for a write that names no
calendar; its writes also register only for a token whose `GOOGLE_OAUTH_SCOPES` holds a calendar write
scope (see its README). `firehydrant` accepts `incident:<incidentId>`. `okta` accepts `user:<userId>`, Okta's own id of one user. `monday` accepts `board:<boardId>` for an item create and `item:<itemId>` for every other write. `azure-devops` accepts `project:<projectName>` for a new ticket and `ticket:<ticketId>` for every other write. `jira` also accepts `alert:<alertId>` for its Operations alerts, by exact alert id only. `iac`
accepts `dir:<workingDirectory>` (Terraform) and `stack:<stackName>` (CloudFormation), and
`kubernetes` accepts `namespace:<namespace>`; the prepare tools that come before their writes
(`iac_terraform_plan`, `iac_cloudformation_changeset_create`, `k8s_manifest_plan` and the others in
`shared/prepare-tool-ids.ts`) need the same term as the write they prepare.
The deploy and mobile-release connectors scope by what the write names: `vercel` accepts `project:<projectId>` (promote) and `deployment:<deploymentId>` (redeploy, which names only its source deployment), `netlify` accepts `site:<siteId>`, and `bitrise`, `codemagic`, `testflight` and `firebase` accept `app:<id>` (the Bitrise app slug, the Codemagic app id, the App Store Connect app id and the Firebase app id, e.g. `app:1:123456789:android:abc`). Their results say `accepted` and name the id to poll: the build, deploy or distribution runs afterwards, and none of them is reported as finished.
Do not derive it from a connector's tool names or action types — `monte-carlo`'s are
`montecarlo_*` and `montecarlo.*`. A variable under any other name is ignored, not rejected.

**Redirects.** A credential header is never sent to another origin. The `gitlab` connector, the flag
connectors (`launchdarkly`, `flagsmith`, `unleash`, `split`), the JSM Operations tools, `azure-devops`, `bitbucket`, `cloudhealth`, `datadog`, `firehydrant`, `flexera`, `google-calendar`, `jira`, `linear`, `monday`, `okta`, the data connectors `bigeye`, `looker`, `monte-carlo`, `powerbi` and `tableau`, `flux` and the deploy and mobile-release connectors (`vercel`, `netlify`, `bitrise`, `codemagic`, `testflight`, `firebase`) refuse any redirect on a write. A read follows at most 3
redirects, only to the same origin or the same host's http -> https upgrade (never https -> http); `azure-devops` follows none.
A login (`looker`, `tableau`, `powerbi`) and a read sent as a POST (`bigeye`, `monte-carlo`) are
refused on any redirect, so the secret in the request is never replayed.
A plain-http `GITLAB_API_BASE_URL` is accepted for a self-hosted server; the token is then sent in
clear.

**A base address needs its scheme.** A variable that holds a service's address (`DATABRICKS_HOST`,
`MLFLOW_HOST`, `WORKDAY_TENANT_HOST`, `ELASTICSEARCH_URL` and the like) must be a full address that
starts with `https://` or `http://`. A bare host such as `dbc-1234.cloud.databricks.com` is refused
with a message that names the variable.

**A folder variable must name a folder that exists.** `DATAPROFILE_DIR`,
`GREAT_EXPECTATIONS_RESULTS_DIR`, `LOCALDB_SCRIPTS_DIR` and `STORYBOOK_DIR`: a folder that is
missing, or a file given in its place, is an error that names the path and the variable, not an
empty result. `storybook` also says when the folder has no `index.json` or `stories.json`, and when
the manifest is not JSON, is larger than 16 MiB, or is there and cannot be read (the error names
the path and the system's code, such as `EACCES`).

**A file that is there but cannot be read is not "nothing there".** `dataprofile_get` gives
`item: null` only when no data file is at the path; broken JSON, a `.json` over 64 MiB and a
`.parquet` whose footer cannot be read are each an error that says which. `localdb_get` does the same
for a `.sql` file over 2 MiB, and `localdb_list` and `localdb_search` name such a file under
`skipped`. `firebase_list` with no `FIREBASE_APP_IDS` returns its empty list with a `note` saying the
variable is not set. `NIMBUS_MCP_AUDIT_LOG` must name a file: a folder is refused in those words, and
the write does not run.

**Time limits.** On the connectors built on the shared JSON client, a read sent as a GET gives up
when the whole answer, redirects included, has not arrived within 15 seconds, and the tool result
says so (`<service>: no answer within 15 s`). That limit is the shared client's own transport's:
a connector that hands the client a transport of its own gets that transport's limit instead,
for a GET as for a POST (`cloudhealth` and `flexera` allow a read 60 seconds; `datadog` allows a
GET 15 seconds and a query 60). A read sent as a POST (a search or filter endpoint) on the shared
transport has no limit. Connectors with a client of their own, `grafana`, `github` and `jenkins` among
them, end a request after 15 seconds too, with their transport's own error text. A write is not
cut off by the connectors built on the shared JSON client, since ending it early would hide
whether it was applied; your client's own tool timeout still applies. `argocd`, `flux`, `mlflow` and `unleash` end a write
after 15 seconds too.

**A sign-in page is not an answer.** When a service answers a read with an HTML page and status
200 (an expired SSO session, a proxy, a captive portal), the connectors built on the shared JSON
client, and `grafana`, say so: `<service> answered with an HTML page where JSON was expected`.
Nothing of the page is repeated. `github` and `jenkins` reads say the same, and
`jenkins_build_log_tail` refuses an answer typed as HTML instead of returning it as the log. The
other connectors with a client of their own do not check this yet.

## Writes on one target run one after another

Standalone, approved writes that name the same scope target run in turn, in the order they were
approved, so that the state the audit log records before a write is the state the write met. What
that means:

- A write that hangs holds up the later ones on its target. When the target is as wide as a
  repository or a mailbox, that is every write there.
- A write that waits is approved and counted against the write budget already. It still runs when its
  turn comes, even if the client has given up on the call: check before asking for it again.
- Nothing else is held back: a change made by another process or another client, or by a write that
  names the same object through a different scope target, can still land in between.

## Three behaviours that look like bugs and are not

**No write tools appear.** Your client does not advertise the MCP `elicitation` capability, so there
is no way to obtain consent and the tools are not offered at all. Reads work normally. **On Claude
Desktop this is the expected state today.** The moment your client ships elicitation support, the
same connector version gains its write tools.

**Every write refuses with "out of scope".** `NIMBUS_MCP_<SERVICE>_WRITE_SCOPE` is unset, or the
scope is set under a name the connector does not read. An empty scope authorises nothing. The
server prints a warning to stderr at startup saying exactly this, naming the variable it reads. An
`argocd` scope carried over from 0.2.1 or earlier is this case: see [Upgrading](#upgrading).

**On Windows, an `azure` or `gcp` call answers "refused to run … it may start a Windows batch
file".** `az` and `gcloud` are batch files on Windows, and `cmd.exe` parses a batch file's arguments
a second time, so an argument holding `% ! " & | < > ^ ( )` or a line break could run a command or
expand an environment variable into it. The connector refuses such an argument instead, before
anything runs. Resource names do not hold these characters: an Azure resource group may hold
parentheses, but `az.cmd` could never take one, since a resource group has no space and so is never
quoted. An Azure subscription given by a display name that holds one is refused — pass its id. The
same applies to any CLI whose first match on `PATH` is a `.cmd` or `.bat`, such as a pip-installed
`aws` v1 ahead of the v2 installer's `aws.exe`. A CloudFormation template is not an argument: it
reaches `aws` as a file, so its quotes never meet `cmd.exe`. The file's path is an argument,
though, so a temp directory whose path holds one of these characters is refused for such an `aws`.

## Optional dependencies

Four connectors need libraries the others do not: `apple` (`imapflow`, `nodemailer`, `tsdav`),
`imap` and `protonmail` (`imapflow`, `nodemailer`), and `dataprofile` (`hyparquet`). They are
declared as **optional** dependencies, so a normal install fetches them and all 108 connectors work
out of the box, while a platform that cannot build one does not break the others.

If you install with optional dependencies disabled, those four fail at startup with a
module-not-found error. The rest are unaffected.

## Upgrading

Each entry is something a standalone setup has to change when it moves to that release. Changes
that need nothing from you are only in the [changelog](../CHANGELOG.md).

### To 0.40.0

**`iac_pulumi_preview` is gone.** It started `pulumi preview` in the directory it was given and
answered only that the command had ended well, never what it showed. Run `pulumi preview` in the
stack directory yourself.

### To 0.23.3

**`apple_calendar_event_delete` is scoped by calendar name.** Earlier versions checked a delete
against `calendar:<event href>`; from 0.23.3 it is checked against the name of the calendar the
event is in, the same `calendar:<name>` term `apple_calendar_event_create` uses. Replace each
`calendar:<href>` term with `calendar:<name>`. One term now allows creating and deleting in that
calendar. A calendar created after the connector started is refused for a delete until
`apple_calendar_list` or a create refreshes the list of known calendars.

**Snowflake object scopes match the resolved name.** `snowflake_tag_set` and
`snowflake_comment_set` are checked against the object as Snowflake resolves it: unquoted parts
upper-cased, quoted parts exactly as written without the quotes. Write terms that way, e.g.
`object:DB.SCH.T`, which now covers `db.sch.t`, `DB.SCH.T` and `"DB"."SCH"."T"`. A lower-case or
quoted term such as `object:db.sch.t` no longer matches.

### To 0.23.1

**Mail writes check every recipient.** A mail send or draft is checked against one
`recipient:<address>` term per address in `to`, `cc` and `bcc`, not against the whole `to` string.
List each address you allow. A term written with a display name, such as
`recipient:Ada <ada@example.com>`, no longer matches: scope `recipient:ada@example.com`.

**A base URL may not carry credentials.** A connector refuses to start with a base URL such as
`JENKINS_BASE_URL=https://user:token@host`. Put the credential in the connector's own variables.

### To 0.2.3

**The audit log's directory must be writable.** Releases up to 0.2.2 needed only the log file to
be writable. If yours sits in a directory the connector cannot write to, every write tool now
refuses until you move the log or make its directory writable. Upgrade every client's connectors
together, too: a connector from 0.2.2 or earlier appends without the lock, and can still break the
chain for the others.

**`NIMBUS_MCP_WRITE_BUDGET` accepts only plain digits.** Anything else now stops a connector that
has write tools from starting, read tools included: an empty value, a sign (`-1`, `+5`), a
fraction (`10.0`), an exponent (`1e3`), a hex value (`0x10`) or a word. Earlier releases read
those as a number, or a word as no limit at all. Unset it for the default of 10, or set a whole
number, where 0 refuses every write.

**On Windows, an argument a batch file would misread is refused.** `az` and `gcloud` are batch
files there, so an `azure` or `gcp` call now refuses an argument holding a `cmd.exe` metacharacter
before anything runs, as
[Three behaviours that look like bugs and are not](#three-behaviours-that-look-like-bugs-and-are-not)
describes. Give an Azure subscription by its id rather than by a display name holding one. On
every platform, every connector that drives a CLI now refuses a value starting with
`-` (earlier releases skipped the `aws`, `azure` and `iac` arguments and some `gcp` and
`kubernetes` positionals), and a value `aws` or `az` would replace by a file's contents is refused
as well: [SECURITY.md](../SECURITY.md) lists the rules.

### To 0.2.2

**`argocd` reads a different write-scope variable.** From 0.2.2 the connector reads
`NIMBUS_MCP_ARGOCD_WRITE_SCOPE`; earlier versions read `NIMBUS_MCP_APP_WRITE_SCOPE` by mistake, so
rename it. The value does not change. The old name is ignored, not read as a fallback: if it is the
only one you set, `argocd_app_sync` and `argocd_app_rollback` refuse every call as out of scope
until you rename it, and the connector warns at startup that `NIMBUS_MCP_ARGOCD_WRITE_SCOPE` is
unset. If you also set `NIMBUS_MCP_ARGOCD_WRITE_SCOPE` before 0.2.2, it was ignored then and takes
effect now, with no warning: check its value, then delete `NIMBUS_MCP_APP_WRITE_SCOPE`.

**Four tools now ask for consent.** `aws_ec2_instance_stop` and `aws_ec2_instance_start` stop and
start EC2 instances, and `slack_message_post_dm` and `teams_message_post_chat` send messages, but
earlier versions registered all four as reads: every client was offered them, with no consent
prompt, scope check, budget or audit record. From 0.2.2 they are write tools like the rest:

- A client without `elicitation`, such as Claude Desktop, no longer sees them.
- Elsewhere a call must first match a scope term, and the session must have write budget left.
  Only then does it ask for your approval, and only an approved call spends one unit of
  `NIMBUS_MCP_WRITE_BUDGET`. The unit is spent before the tool runs, so a call that fails
  still uses it. The scope terms are `instance:<instanceIds>` in `NIMBUS_MCP_AWS_WRITE_SCOPE`,
  `user:<user_ids>` in `NIMBUS_MCP_SLACK_WRITE_SCOPE`, or `chat:<chatId>` in
  `NIMBUS_MCP_TEAMS_WRITE_SCOPE`. The
  `instance` and `user` kinds are new in 0.2.2, so no AWS or Slack scope written for an earlier
  version covers these tools.
- A term must equal the argument exactly as the tool receives it, and terms are separated by
  commas, so an `instanceIds` or `user_ids` value that lists several IDs with commas never matches:
  that call always refuses.

All of this is standalone behaviour. Under the Nimbus gateway the connector registers these tools
as before and does not enforce the write scope. It still parses the scope at startup, so a
malformed term stops the connector from starting there too.
