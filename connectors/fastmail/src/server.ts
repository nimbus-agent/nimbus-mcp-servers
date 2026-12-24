import { createConnectorServer } from "../../../shared/connector-server.ts";
import { createFetchJmapClient } from "./jmap-client.ts";
import { registerFastmailTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-fastmail" });
registerFastmailTools(server, createFetchJmapClient());

await start();
