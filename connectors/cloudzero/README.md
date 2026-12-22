# CloudZero Connector

First-party Nimbus MCP connector for [CloudZero](https://www.cloudzero.com), over the CloudZero API
v2 at `https://api.cloudzero.com`. This README is completed as the connector's tools land.

## Environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `CLOUDZERO_API_KEY` | yes | A CloudZero API key, sent as the raw `Authorization` header (no `Bearer` prefix). |
| `CLOUDZERO_TEST_KEY` | no | Runs the requests that support it in CloudZero's isolated test mode. |
