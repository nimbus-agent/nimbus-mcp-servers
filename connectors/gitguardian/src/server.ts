import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGitguardianTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-gitguardian" });

registerGitguardianTools(server);

await start();
