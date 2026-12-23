import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerOktaTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-okta", version: "0.1.0" });

registerOktaTools(server);

await start();
