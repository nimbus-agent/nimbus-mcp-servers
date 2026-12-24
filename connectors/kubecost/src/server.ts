import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerKubecostTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-kubecost" });

registerKubecostTools(server);

await start();
