import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerTestflightTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-testflight" });

registerTestflightTools(server);

await start();
