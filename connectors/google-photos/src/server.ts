import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGooglePhotosTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-google-photos" });

registerGooglePhotosTools(server);

await start();
