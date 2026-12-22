import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerFlexeraTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-flexera", version: "0.1.0" });

registerFlexeraTools(server);

await start();
