import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerSplitTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-split" });

registerSplitTools(server);

await start();
