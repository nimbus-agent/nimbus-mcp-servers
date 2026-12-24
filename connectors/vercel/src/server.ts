import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerVercelTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-vercel" });

registerVercelTools(server);

await start();
