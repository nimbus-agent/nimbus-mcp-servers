import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerCodemagicTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-codemagic" });

registerCodemagicTools(server);

await start();
