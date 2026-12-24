import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerCloudhealthTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-cloudhealth" });

registerCloudhealthTools(server);

await start();
