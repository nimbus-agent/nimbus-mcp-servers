import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGoogleDriveTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-google-drive" });

registerGoogleDriveTools(server);

await start();
