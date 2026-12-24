import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerCloudzeroTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-cloudzero" });

registerCloudzeroTools(server);

await start();
