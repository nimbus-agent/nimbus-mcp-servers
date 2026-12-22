import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerCloudzeroTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-cloudzero", version: "0.1.0" });

registerCloudzeroTools(server);

await start();
