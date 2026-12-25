import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSlackTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-slack" });

registerSlackTools(server);

await start();
