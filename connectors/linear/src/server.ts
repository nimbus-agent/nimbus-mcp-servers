import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerLinearTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-linear" });

registerLinearTools(server);

await start();
