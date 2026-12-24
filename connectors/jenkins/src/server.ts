import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerJenkinsTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-jenkins" });

registerJenkinsTools(mcp);

await start();
