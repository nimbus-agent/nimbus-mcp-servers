import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerKubernetesTools } from "./tools.ts";

const { server: mcp, start } = createConnectorServer({
  name: "nimbus-kubernetes",
});

registerKubernetesTools(mcp);

await start();
