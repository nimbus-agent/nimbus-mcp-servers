import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerFlexeraTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-flexera" });

registerFlexeraTools(server);

await start();
