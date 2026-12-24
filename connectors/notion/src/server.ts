import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerNotionTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-notion" });

registerNotionTools(server);

await start();
