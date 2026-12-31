# Changelog

## [0.41.2](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.41.1...connectors-v0.41.2) (2026-12-31)


### Bug Fixes

* **deps:** move the mail sender to nodemailer 11 ([#250](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/250)) ([c9488b0](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/c9488b0a6cf8d4df8ea1a4c3d136a3bd683964e2))

## [0.41.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.41.0...connectors-v0.41.1) (2026-12-31)


### Bug Fixes

* compare every connector's tool names, and say which were not ([#256](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/256)) ([104e244](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/104e2448df3e1be2c468177cd97ad8dbe6b3f308))
* say that a change may have been applied when it times out ([#255](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/255)) ([11811af](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/11811af4b025ac153d3caf8f0144215f7c1d9143))

## [0.41.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.40.1...connectors-v0.41.0) (2026-12-30)


### Features

* **azure-devops:** a connector for tickets, each change with approval ([#253](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/253)) ([c2bd4ab](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/c2bd4ab2fbbbde1824830c22536e669081a1add7))

## [0.40.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.40.0...connectors-v0.40.1) (2026-12-29)


### Bug Fixes

* **deps:** update the packages of the connectors ([#247](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/247)) ([88ce31f](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/88ce31f434fd897d7f1b78f1a29f1fb04b77cc45))

## [0.40.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.39.4...connectors-v0.40.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **iac:** drop iac_pulumi_preview, which never returned a preview ([#245](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/245))

### Features

* **iac:** drop iac_pulumi_preview, which never returned a preview ([#245](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/245)) ([008b0bc](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/008b0bc6e784b66859835c24ccbc39f89170116e))

## [0.39.4](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.39.3...connectors-v0.39.4) (2026-12-28)


### Bug Fixes

* start command-line tools inside the gateway's sandbox on every Windows version ([#229](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/229)) ([54beaf9](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/54beaf9fd8f9bc064c067f115805da2f142be1c2))

## [0.39.3](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.39.2...connectors-v0.39.3) (2026-12-28)


### Bug Fixes

* **obsidian:** an error no longer shows where a vault is on disk ([#227](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/227)) ([f4bda2d](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f4bda2d9c02a81e818a0eed1d94c0b4445a8c789))

## [0.39.2](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.39.1...connectors-v0.39.2) (2026-12-28)


### Bug Fixes

* **monday:** show a value that is not text as JSON, not [object Object] ([#214](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/214)) ([b85bd59](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/b85bd59e8c4364f5c158f4279348deee8d56ee59))

## [0.39.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.39.0...connectors-v0.39.1) (2026-12-26)


### Bug Fixes

* **connectors:** run the Azure App Service and AKS tools as the saved app ([#212](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/212)) ([33bdeb6](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/33bdeb673ea0ce73c6eac21ca86e24b14139e812))

## [0.39.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.38.0...connectors-v0.39.0) (2026-12-26)


### Features

* **connectors:** add a monday.com connector ([#210](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/210)) ([5813fd2](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/5813fd23248043b9b025e8f732ee048c6630e97e))

## [0.38.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.37.4...connectors-v0.38.0) (2026-12-26)


### Features

* **connectors:** say in tools/list whether a tool only reads ([#197](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/197)) ([833f565](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/833f5654442a157fc3496d13cc81245076e5bc3a))


### Bug Fixes

* **standalone:** refuse to send a tool result over 4 MiB ([#201](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/201)) ([5ae6bf0](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/5ae6bf096284faa79918ae34a0b93e42e475fa02))

## [0.37.4](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.37.3...connectors-v0.37.4) (2026-12-25)


### Bug Fixes

* **connectors:** flag refused writes, show what a Terraform plan does, and clean up old plans ([#206](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/206)) ([1f88274](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/1f88274e2a15ddda8c05171f444b4bbbe229f616))

## [0.37.3](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.37.2...connectors-v0.37.3) (2026-12-25)


### Bug Fixes

* **connectors:** write the Obsidian daily note in the Windows sandbox, and name the service in read errors ([#203](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/203)) ([39e93fc](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/39e93fc610f8b00da74855904dd00508bd748850))

## [0.37.2](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.37.1...connectors-v0.37.2) (2026-12-24)


### Bug Fixes

* **connectors:** end a read the service never answers, and say when the answer is a sign-in page ([#194](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/194)) ([e8ff2d8](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e8ff2d8dc292ed101bd59f4194c3283cf1fba2ba))
* **connectors:** full Jenkins job names, note-only reads in obsidian_get, and a missing vault is an error ([#196](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/196)) ([4a314b4](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/4a314b4f8d37aab738209d438052b30505d60de4))
* **connectors:** report the package version as serverInfo.version ([#199](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/199)) ([778c5bb](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/778c5bb6b5f7c30f7bda2a5abc24eaa00a63fcee))
* **connectors:** say when a folder is missing, a file cannot be read or an address has no scheme ([#200](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/200)) ([c2c07c4](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/c2c07c4f19a0a4e5b62d498e3fcdc80c869e77ec))
* **connectors:** small faults found by the standalone test ([#198](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/198)) ([e7f723a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e7f723a12459ad1bca9e9826275783f29c73eafd))

## [0.37.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.37.0...connectors-v0.37.1) (2026-12-24)


### Bug Fixes

* **connectors:** never replay a login or a token across a redirect ([#193](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/193)) ([06f7d64](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/06f7d640f82fc7a39fa7ee327dac3ed22dbd8738))

## [0.37.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.36.0...connectors-v0.37.0) (2026-12-23)


### Features

* **launcher:** list connector ids, and set up a client in one command ([#192](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/192)) ([0a3a348](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/0a3a348f52a7335654527204f38cc5fb96407e71))


### Bug Fixes

* **firehydrant:** name the item type its incidents are indexed as ([#190](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/190)) ([62658a3](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/62658a3b2626efbdf1673e1b80c513da8d2d0fbb))

## [0.36.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.35.0...connectors-v0.36.0) (2026-12-23)


### Features

* **firehydrant:** a new connector that reads, resolves and closes incidents ([#188](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/188)) ([f39581b](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f39581b3b30264b76554415c7968bda95b894271))
* **flexera:** a new connector, with cost, anomaly, recommendation and budget tools ([#183](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/183)) ([22a25bc](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/22a25bc057cbb7a86740f62ea9b47275967ddb19))
* **okta:** a new connector that suspends or unsuspends one user ([#187](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/187)) ([cefffa7](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/cefffa74a5c61f777feee86f0d98ab275a1a1f3f))
* **okta:** a suspension names the login it is for, and refuses another account ([#189](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/189)) ([1853f16](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/1853f1659d73904046dcf1f84fc9350a5c655a3f))


### Bug Fixes

* **consent:** run approved writes on one target one after another ([#184](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/184)) ([d60c527](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/d60c52765501653465e555fc990639b192a01834))
* **wiz:** ask for issues the way Wiz's published clients do ([#185](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/185)) ([abfbe17](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/abfbe17e7f1633732592caab2f44691211d5d2f0))

## [0.35.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.34.0...connectors-v0.35.0) (2026-12-22)


### Features

* **cloudhealth:** a new connector, with cost, budget, anomaly and rightsizing tools ([#181](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/181)) ([d003e17](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/d003e174b443a185b965b0bc9fe16d0dda394348))

## [0.34.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.33.0...connectors-v0.34.0) (2026-12-22)


### Features

* **datadog:** Cloud Cost reads and budget writes ([#179](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/179)) ([2e6b087](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/2e6b0879cef77b6ce3a53153f777d8738f431945))

## [0.33.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.32.0...connectors-v0.33.0) (2026-12-22)


### Features

* **cloudzero:** a new connector, with cost, budget, insight and recommendation reads and writes ([#175](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/175)) ([50f390d](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/50f390d7aa78fc8c947b632c499fc125d5fb9dd0))

## [0.32.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.31.0...connectors-v0.32.0) (2026-12-22)


### Features

* **kubecost:** budgets and alerts, with budget writes behind consent ([#171](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/171)) ([9f8c806](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9f8c8067ca88f61eb6aef0845e61ebf573821b61))

## [0.31.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.30.1...connectors-v0.31.0) (2026-12-22)


### Features

* **vantage:** budgets (read and write) and anomaly alerts (read) ([#169](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/169)) ([49773f3](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/49773f30125c485b9f6e11d4d500f2d76f19bb1e))

## [0.30.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.30.0...connectors-v0.30.1) (2026-12-21)


### Bug Fixes

* **cost:** register the azure and gcp cost writes in a shape the gateway's write scan reads ([#167](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/167)) ([18066fe](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/18066fed81f7cafbe0fbe67fb1426e89332c2042))

## [0.30.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.29.0...connectors-v0.30.0) (2026-12-21)


### Features

* **gcp:** cost reads and writes over Google REST and the BigQuery billing export ([#164](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/164)) ([195e1c9](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/195e1c943110fb4ae6d3599dff580966064461e4))

## [0.29.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.28.0...connectors-v0.29.0) (2026-12-21)


### Features

* **azure:** Cost Management, budgets and Advisor, with writes behind consent ([#161](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/161)) ([c22b9e3](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/c22b9e339fe8839be61cc5e7c85d62297f210190))


### Bug Fixes

* **jira:** search issues and epics on the enhanced JQL search ([#163](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/163)) ([020cd6d](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/020cd6d48dcff57331184cd8fef6a463f6ba28a5))

## [0.28.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.27.0...connectors-v0.28.0) (2026-12-21)


### Features

* **aws:** Cost Explorer, budgets, anomalies and Cost Optimization Hub, with writes behind consent ([#159](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/159)) ([88d2038](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/88d20386a9b8462688e0db741dcb54444ce26d50))

## [0.27.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.26.0...connectors-v0.27.0) (2026-12-20)


### ⚠ BREAKING CHANGES

* **cost:** a shared cost kit; vantage, kubecost and opencost return its shapes ([#157](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/157))

### Features

* **cost:** a shared cost kit; vantage, kubecost and opencost return its shapes ([#157](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/157)) ([d443d87](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/d443d87be933bb20e14e7d041727825ad72e6e52))

## [0.26.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.25.1...connectors-v0.26.0) (2026-12-15)


### Features

* **github:** github_issue_search, a repo-scoped issue search for a quoted text ([#154](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/154)) ([8791f20](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/8791f200b209f30f2c97797a02ed484e842d63e9))

## [0.25.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.25.0...connectors-v0.25.1) (2026-12-15)


### Bug Fixes

* **monte-carlo,bigeye:** call the vendors' documented list APIs ([#152](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/152)) ([b4c06c8](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/b4c06c8c0b5516d8c94fe2322988bb5be9bd4fcd))

## [0.25.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.24.0...connectors-v0.25.0) (2026-12-15)


### Features

* **security:** triage tools for Semgrep, SonarQube issues and hotspots, and GitGuardian ([#149](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/149)) ([83f8da8](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/83f8da8f8e34a99113d9aac8bfe259fa85d19d14))

## [0.24.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.23.4...connectors-v0.24.0) (2026-12-14)


### Features

* **gitguardian:** a read-only GitGuardian secret-incidents connector ([#147](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/147)) ([a0cbd02](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/a0cbd028a411c0625bb401e381c21e7017f1d346))

## [0.23.4](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.23.3...connectors-v0.23.4) (2026-11-28)


### Bug Fixes

* say a refused read sent as a POST wrote nothing; document the 0.23.x scope changes ([#138](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/138)) ([e2cf0b8](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e2cf0b84d042c0b66d75c3e5704b3f70bc53e329))

## [0.23.3](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.23.2...connectors-v0.23.3) (2026-11-28)


### Bug Fixes

* declare argocd sync/rollback, looker run_once and pulumi up unrecoverable ([#134](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/134)) ([3e001ba](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/3e001ba3ab8b5b49318119b24c277072bd12f0f0))
* route the remaining direct-fetch connectors through the guarded fetch ([#136](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/136)) ([e1b3210](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e1b3210f781a82635e753786cc52c2ed2641d48a))
* scope apple calendar delete by calendar name and normalise snowflake object scope ([#135](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/135)) ([f83b652](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f83b6520d0b34901ae57030fcf2e944545d4d560))

## [0.23.2](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.23.1...connectors-v0.23.2) (2026-11-28)


### Bug Fixes

* **jenkins:** refuse a 307 or 308 on a write instead of reading it as done ([#132](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/132)) ([10064ad](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/10064ad067ee2bdccda67f84e338e726e9421c9a))

## [0.23.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.23.0...connectors-v0.23.1) (2026-11-28)


### Bug Fixes

* check every mail recipient against the write scope ([#127](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/127)) ([4f72be6](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/4f72be67a3c2d88ee5c9dea0cd32894e4cbd8b11))
* declare jira_issue_update and aws_lambda_invoke unrecoverable, with a pre-state ([#128](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/128)) ([6029903](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/6029903ac27ffc8cefabc1c1ce30fbbc66f1a304))
* encode non-ASCII Gmail subjects; refuse an unknown Obsidian vault ([#129](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/129)) ([e52ee94](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e52ee94b065f3b917280fca5982e6b9735c09aa1))
* keep grafana, sentry and circleci requests on their own endpoints ([#122](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/122)) ([dcfca2f](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/dcfca2f23b826f69da38d557a0bb4aed097de1c6))
* refuse a base URL that carries credentials ([#121](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/121)) ([cde5b7a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/cde5b7a4d76d59fe21868ec2a77870239f9eabb3))
* refuse a dot segment or JQL where the model names a path or a project ([#125](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/125)) ([365817e](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/365817e78036deaf817d6ca3b25f8ff8cb8842f4))
* route the direct-fetch connectors through the guarded fetch ([#130](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/130)) ([dc6a5d3](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/dc6a5d3097d820642816b47778710e627fb35d65))

## [0.23.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.22.0...connectors-v0.23.0) (2026-11-28)


### Features

* scrub credentials and local paths from standalone tool errors ([#119](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/119)) ([11d8460](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/11d8460be6f71d63667d65154dadb720b071c77d))

## [0.22.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.21.0...connectors-v0.22.0) (2026-11-27)


### Features

* unleash and split connectors, with flag reads and owner-approved writes ([#114](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/114)) ([641f8ff](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/641f8ff613e7bfaf37c476a5a1a8725986e335a7))

## [0.21.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.20.0...connectors-v0.21.0) (2026-11-27)


### Features

* aws_lambda_get, iac_terraform_init and CloudFormation change-set reads ([#112](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/112)) ([869f760](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/869f76028d76020d7d5b31d89ee63cab4e2964f6))

## [0.20.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.19.0...connectors-v0.20.0) (2026-11-27)


### Features

* **google-calendar:** event create, update and delete writes ([#110](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/110)) ([f023e75](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f023e757ec27dca1c40b9370339862cd639b85fd))

## [0.19.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.18.0...connectors-v0.19.0) (2026-11-27)


### Features

* code-review and issue writes for github, gitlab, jira and linear ([#108](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/108)) ([2577fc9](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/2577fc917f1914e34b073bcfc5b764d26f500387))

## [0.18.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.17.3...connectors-v0.18.0) (2026-11-26)


### Features

* **bitbucket:** add bitbucket_pr_comment_create and the connector-tool skill ([#105](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/105)) ([243da97](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/243da97a590b22a85727e9640ca44e72a9d473ba))

## [0.17.3](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.17.2...connectors-v0.17.3) (2026-11-25)


### Bug Fixes

* **vantage:** send filter=() when no cost report token is set ([#101](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/101)) ([ed7317a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/ed7317af3134dcd3b41cbec4925a85476398dc85))

## [0.17.2](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.17.1...connectors-v0.17.2) (2026-11-24)


### Bug Fixes

* **snowflake:** snowflake_list and snowflake_get return each table's columns ([#99](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/99)) ([114634a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/114634ad58efa1b11b31802817a276f4909fe106))

## [0.17.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.17.0...connectors-v0.17.1) (2026-11-24)


### Miscellaneous Chores

* release 0.17.1 ([#96](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/96)) ([fda6a07](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/fda6a0727373a5bc410b8e4a76f4112c592c6096))

## [0.17.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.16.0...connectors-v0.17.0) (2026-11-23)


### Features

* **opencost,kubecost:** read-only Kubernetes cost allocation connectors ([#91](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/91)) ([375562e](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/375562ef1e8bb3e9d0b52aa6af5fa2ffa8d10a0c))

## [0.16.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.15.0...connectors-v0.16.0) (2026-11-23)


### Features

* **iac:** terraform refresh-only plan and apply tools ([#90](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/90)) ([e54d0cf](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e54d0cfb6352ef1d45eb2bf5565e705cbfd7e6ee))

## [0.15.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.14.0...connectors-v0.15.0) (2026-11-16)


### Features

* standalone connectors answer both MCP protocol eras, and write consent works with a 2026-07-28 client ([#88](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/88)) ([228ec24](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/228ec242f193ddd379008e17528ab6ad67ea2905))

## [0.14.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.13.0...connectors-v0.14.0) (2026-11-12)


### Features

* **vantage:** read-only Vantage cloud-cost connector (FinOps FO1) ([#85](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/85)) ([ee1d803](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/ee1d803cb3c5ac7ba20ed7db89c46180083f214f))

## [0.13.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.12.0...connectors-v0.13.0) (2026-11-11)


### Features

* **google-calendar:** read-only Google Calendar connector (calendar list, event list, event get) ([#83](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/83)) ([1dcf7bc](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/1dcf7bc9cb8a1839fd8e5a467d4007bff954fe62))

## [0.12.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.11.0...connectors-v0.12.0) (2026-11-10)


### Features

* **gmail:** archive a thread (gmail_thread_archive), registered only with gmail.modify ([#81](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/81)) ([39525a9](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/39525a92174e91ba4e4c85e736608210fdc5bbf1))

## [0.11.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.10.0...connectors-v0.11.0) (2026-11-10)


### ⚠ BREAKING CHANGES

* **connectors:** kubernetes built-in diff, re-diff on apply, required context and namespace, and TestFlight public-link guard ([#79](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/79))

### Features

* **connectors:** kubernetes built-in diff, re-diff on apply, required context and namespace, and TestFlight public-link guard ([#79](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/79)) ([2ca5209](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/2ca5209639b06f19f91875d54d73ad2d8d32f112))

## [0.10.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.9.0...connectors-v0.10.0) (2026-11-09)


### Features

* **connectors:** vercel, netlify, bitrise, codemagic, testflight and firebase distribution writes ([#77](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/77)) ([7d7797c](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/7d7797cd47667cb1fa1bd10e8f71cd6d4788c015))

## [0.9.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.8.0...connectors-v0.9.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* **connectors:** plan-bound terraform and cloudformation, kubernetes manifest apply, pulumi up refused ([#75](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/75))

### Features

* **connectors:** plan-bound terraform and cloudformation, kubernetes manifest apply, pulumi up refused ([#75](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/75)) ([32934d5](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/32934d5560994c3c96ecd36a0dd865cfe77f99b9))

## [0.8.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.7.0...connectors-v0.8.0) (2026-11-07)


### Features

* **connectors:** Wave 4 reads, commit tools and the prepare-tool kit ([#73](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/73)) ([3b56b31](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/3b56b3146f11f728237a216f766012a66cb7ce4d))

## [0.7.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.6.0...connectors-v0.7.0) (2026-11-07)


### Features

* **connectors:** slack blocks and views.open, teams adaptive-card attachments for ChatOps typed confirmation ([#71](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/71)) ([357e8fd](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/357e8fd38ca036283d1bb6c5301a6817bb4e7831))

## [0.6.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.5.0...connectors-v0.6.0) (2026-11-06)


### Features

* **connectors:** Wave 3 write tools for GitHub, GitLab, LaunchDarkly, Flagsmith and JSM Operations ([#69](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/69)) ([79f558a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/79f558aa742373d08e4af80a493342fc827aec92))

## [0.5.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.4.0...connectors-v0.5.0) (2026-11-05)


### Features

* **connectors:** confluence page ancestors, an obsidian daily-note read, stricter icloud events ([#66](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/66)) ([864574a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/864574a29491af0d474fe79151a34aa35a213446))

## [0.4.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.3.0...connectors-v0.4.0) (2026-11-05)


### Features

* **connectors:** Wave-2 write tools for GitHub, GitLab, Jira, Outlook, Discord and Confluence ([#64](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/64)) ([c7c35e6](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/c7c35e6b6e82b0aa1fffcfc7c0a69d3673e3cd72))

## [0.3.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.2.4...connectors-v0.3.0) (2026-10-20)


### Features

* **readwise:** self-contained extension package with sync ([#59](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/59)) ([fcbc6a5](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/fcbc6a5d6bf9f4590cd39a4350d183b72506ebd1))

## [0.2.4](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.2.3...connectors-v0.2.4) (2026-10-05)


### Bug Fixes

* **connectors:** declare the MCP logging capability on every connector with write tools, so the consent kit's notifications reach the client, and append each audit entry before notifying ([e11b689](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e11b6897528ba2a1c721dc7a53de8def7e3c18eb))
* **connectors:** deploy a CloudFormation template from a file with --template-file, which aws cloudformation deploy requires, read as UTF-8 by AWS CLI v1 and v2; every call failed before, and a template over 51,200 bytes is now refused before consent ([e11b689](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e11b6897528ba2a1c721dc7a53de8def7e3c18eb))
* **connectors:** run iac_terraform_plan, apply and destroy with -chdir=DIR, which terraform requires; given -chdir DIR, every call failed ([e11b689](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e11b6897528ba2a1c721dc7a53de8def7e3c18eb))
* **shared:** start a bare az or gcloud on Windows when the environment spells the search path Path, as a process started from PowerShell does, where both failed with ENOENT ([e11b689](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/e11b6897528ba2a1c721dc7a53de8def7e3c18eb))

## [0.2.3](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.2.2...connectors-v0.2.3) (2026-10-05)


### Bug Fixes

* **connectors:** check every argument kubernetes, gcp, azure, aws and iac pass to a CLI, so a pod, deployment, service or cluster name can no longer reach kubectl or gcloud as a flag such as --kubeconfig ([849f0c0](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/849f0c04bbee1f811319b7e792bb2ec356b9062b))
* **connectors:** refuse aws argument values starting with file://, fileb://, http:// or https:// or holding @=, and az values starting with @ or holding =@, which the CLI would replace by a local file's contents ([849f0c0](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/849f0c04bbee1f811319b7e792bb2ec356b9062b))
* **shared:** on Windows, refuse an argument holding a cmd.exe metacharacter when the CLI found first on PATH is a batch file such as az.cmd or gcloud.cmd, whose arguments cmd.exe parses a second time and could run a second command from ([849f0c0](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/849f0c04bbee1f811319b7e792bb2ec356b9062b))
* **shared:** refuse a write budget that is not plain digits instead of running uncapped ([cf7f0ed](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/cf7f0ed0bd73db19f7dd67cc0690e99c82bf6795))
* **shared:** report an audit-log line that parses as JSON but has no string prev or hash link as the place the chain breaks, where verification used to throw a TypeError ([f1ce53a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f1ce53a213abadf4cae8208351b51cc78329ab8b))
* **shared:** serialise audit-log appends within a connector and, through a lock file beside the log, across connector processes sharing one NIMBUS_MCP_AUDIT_LOG, so parallel writes no longer break the hash chain ([f1ce53a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f1ce53a213abadf4cae8208351b51cc78329ab8b))
* **shared:** stop a connector with write tools at startup on an empty write budget, or one with a sign, decimal point, exponent or hex prefix such as -1, +5, 10.0 or 1e3, all of which used to be read as some number ([cf7f0ed](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/cf7f0ed0bd73db19f7dd67cc0690e99c82bf6795))
* **shared:** stop parallel write calls from overrunning the budget ([cf7f0ed](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/cf7f0ed0bd73db19f7dd67cc0690e99c82bf6795))
* **shared:** when a write tool ran but recording it failed, say the tool ran instead of recording the write as failed, and when both the tool and its failure record fail, report the tool's own error first ([f1ce53a](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/f1ce53a213abadf4cae8208351b51cc78329ab8b))

## [0.2.2](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.2.1...connectors-v0.2.2) (2026-10-04)


### Bug Fixes

* **apple:** let one write scope enable both the mail and the calendar writes ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **argocd:** read the documented NIMBUS_MCP_ARGOCD_WRITE_SCOPE ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **aws:** remove the aws_lambda_invoke temp directory however the call ends ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **bitbucket:** refuse a next-page URL on another host instead of sending it the credentials ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **connectors:** register four mutating tools through the consent kit ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **connectors:** request six list and search tools relative to their API base ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **deps:** update the MCP SDK, zod, imapflow, nodemailer, tsdav and hyparquet to their latest releases ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **kubernetes:** record the namespace a pod delete defaulted to ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))
* **shared:** hash an audit entry exactly as it is written ([9082176](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9082176abfdb990121b6fdd3232f967bfbbfbe31))

## [0.2.1](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.2.0...connectors-v0.2.1) (2026-08-27)


### Bug Fixes

* green the Sonar gate by fixing the code, not by excluding it ([#18](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/18)) ([9823f33](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/9823f33da4eb9c538ef9fe51161d3a7898dff6b9))

## [0.2.0](https://github.com/nimbus-agent/nimbus-mcp-servers/compare/connectors-v0.1.1...connectors-v0.2.0) (2026-08-27)


### Features

* port the connector entrypoint and dependency gates from the monorepo ([#5](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/5)) ([1be32e6](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/1be32e63e39651d8a1a698673dd9304a8e352bb9))
* port the sandbox contract runner from the monorepo ([#6](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/6)) ([04c0392](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/04c039293c5427de608dff75ccd1bbce149da650))


### Bug Fixes

* ship the types consumers need, and export ./package.json (0.1.2) ([#7](https://github.com/nimbus-agent/nimbus-mcp-servers/issues/7)) ([be6780d](https://github.com/nimbus-agent/nimbus-mcp-servers/commit/be6780d6a1c9bff8e78e8b3e447e10aeac03fda8))
