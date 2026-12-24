import { createConnectorServer } from "../../../shared/connector-server.ts";
import { registerBitbucketTools } from "./tools.ts";

const { server, start } = createConnectorServer({ name: "nimbus-bitbucket" });

registerBitbucketTools(server);

await start();
