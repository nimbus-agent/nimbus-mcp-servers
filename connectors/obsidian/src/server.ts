import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerObsidianTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-obsidian" });

registerObsidianTools(server);

await start();
