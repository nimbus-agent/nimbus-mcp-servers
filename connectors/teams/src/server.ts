import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerTeamsTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-teams" });

registerTeamsTools(server);

await start();
