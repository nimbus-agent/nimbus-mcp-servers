import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerLaunchdarklyTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-launchdarkly" });

registerLaunchdarklyTools(server);

await start();
