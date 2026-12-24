import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerOutlookTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-outlook" });

registerOutlookTools(server);

await start();
