import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerGoogleCalendarTools } from "./tools.ts";

const { server, start } = createConnectorServer({
  name: "nimbus-google-calendar",
});

registerGoogleCalendarTools(server);

await start();
