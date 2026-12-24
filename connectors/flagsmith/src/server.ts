import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerFlagsmithTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-flagsmith" });

registerFlagsmithTools(server);

await start();
