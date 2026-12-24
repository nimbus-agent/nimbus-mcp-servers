import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerOktaTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-okta" });

registerOktaTools(server);

await start();
