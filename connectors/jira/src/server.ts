import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerJiraTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-jira" });

registerJiraTools(server);

await start();
