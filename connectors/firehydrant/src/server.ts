import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerFirehydrantTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-firehydrant" });

registerFirehydrantTools(server);

await start();
