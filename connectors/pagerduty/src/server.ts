import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerPagerdutyTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({
  name: "nimbus-pagerduty",
});

registerPagerdutyTools(mcp);

await start();
