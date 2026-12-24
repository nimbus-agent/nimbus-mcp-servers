import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerDatadogTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-datadog" });

registerDatadogTools(mcp);

await start();
