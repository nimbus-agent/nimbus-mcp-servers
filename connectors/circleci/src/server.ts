import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerCircleciTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({ name: "nimbus-circleci" });

registerCircleciTools(mcp);

await start();
