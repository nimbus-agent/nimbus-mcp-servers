import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSemgrepTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-semgrep", version: "0.1.0" });

registerSemgrepTools(server);

await start();
