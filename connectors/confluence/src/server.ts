import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerConfluenceTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-confluence" });

registerConfluenceTools(server);

await start();
