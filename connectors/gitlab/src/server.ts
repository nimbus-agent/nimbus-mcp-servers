import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGitlabTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-gitlab" });

registerGitlabTools(server);

await start();
