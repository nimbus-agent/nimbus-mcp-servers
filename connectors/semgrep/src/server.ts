import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSemgrepTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-semgrep" });

registerSemgrepTools(server);

await start();
