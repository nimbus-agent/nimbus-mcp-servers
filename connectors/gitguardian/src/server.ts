import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGitguardianTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-gitguardian", version: "0.1.0" });

registerGitguardianTools(server);

await start();
