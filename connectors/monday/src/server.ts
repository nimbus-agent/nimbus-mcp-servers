import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerMondayTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-monday" });

registerMondayTools(server);

await start();
