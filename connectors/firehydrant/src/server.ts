import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerFirehydrantTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-firehydrant", version: "0.1.0" });

registerFirehydrantTools(server);

await start();
