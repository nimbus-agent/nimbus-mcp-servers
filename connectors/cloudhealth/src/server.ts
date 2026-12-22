import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerCloudhealthTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-cloudhealth", version: "0.1.0" });

registerCloudhealthTools(server);

await start();
