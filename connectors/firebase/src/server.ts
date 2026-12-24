import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerFirebaseTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-firebase" });

registerFirebaseTools(server);

await start();
