import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerOnedriveTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-onedrive" });

registerOnedriveTools(server);

await start();
