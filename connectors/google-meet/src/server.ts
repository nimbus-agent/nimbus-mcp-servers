import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGoogleMeetTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-google-meet" });

registerGoogleMeetTools(server);

await start();
