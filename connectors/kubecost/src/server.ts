import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerKubecostTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-kubecost", version: "0.1.0" });

registerKubecostTools(server);

await start();
