import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGmailTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-gmail" });

registerGmailTools(server);

await start();
