import { runReadOnlyMcpConnector } from "../../../shared/run-read-only-mcp-connector.ts";
import { registerGitguardianTools } from "./tools.ts";

await runReadOnlyMcpConnector("nimbus-gitguardian", (reg) => {
  registerGitguardianTools(reg);
});
