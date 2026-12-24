import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerUnleashTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-unleash" });

registerUnleashTools(server);

await start();
