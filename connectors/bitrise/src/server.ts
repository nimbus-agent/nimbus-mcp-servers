import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerBitriseTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-bitrise" });

registerBitriseTools(server);

await start();
