/**
 * ProtonMail (via ProtonMail Bridge) connector entry point.
 *
 * The Bridge speaks standard IMAP/SMTP on the loopback interface, so the
 * transport itself is the shared `shared/imapflow-adapter.ts`. What is specific
 * to ProtonMail is only the configuration below: loopback defaults, STARTTLS
 * rather than implicit TLS, and a Bridge-generated self-signed certificate.
 */

import { createConnectorServer } from "../../../shared/connector-server.ts";
import { optionalEnv } from "../../../shared/env-json-api.ts";
import { envInt } from "../../../shared/imap-tool-kit.ts";
import { createImapFlowClient, createNodemailerMailer } from "../../../shared/imapflow-adapter.ts";
import { requireAllProcessEnv } from "../../../shared/require-env.ts";
import { registerProtonmailTools } from "./tools.ts";

// ProtonMail Bridge loopback defaults.
const DEFAULT_IMAP_HOST = "127.0.0.1";
const DEFAULT_IMAP_PORT = 1143;
const DEFAULT_SMTP_HOST = "127.0.0.1";
const DEFAULT_SMTP_PORT = 1025;

/**
 * The Bridge listens on localhost with a self-signed certificate, so chain
 * verification is disabled and TLS is not implicit. Both are safe here and only
 * here: the connection never leaves 127.0.0.1.
 */
const BRIDGE_TLS = { secure: false, rejectUnauthorized: false } as const;

// Read together, so one failed start names every variable that is missing.
const env = requireAllProcessEnv([
  "PROTONMAIL_USERNAME",
  "PROTONMAIL_PASSWORD",
  "PROTONMAIL_SMTP_USERNAME",
  "PROTONMAIL_SMTP_PASSWORD",
]);

const { server, start } = createConnectorServer({ name: "nimbus-protonmail", version: "0.1.0" });

registerProtonmailTools(
  server,
  createImapFlowClient({
    host: optionalEnv("PROTONMAIL_HOST", DEFAULT_IMAP_HOST),
    port: envInt("PROTONMAIL_PORT", DEFAULT_IMAP_PORT),
    user: env.PROTONMAIL_USERNAME,
    pass: env.PROTONMAIL_PASSWORD,
    ...BRIDGE_TLS,
  }),
  createNodemailerMailer({
    host: optionalEnv("PROTONMAIL_SMTP_HOST", DEFAULT_SMTP_HOST),
    port: envInt("PROTONMAIL_SMTP_PORT", DEFAULT_SMTP_PORT),
    user: env.PROTONMAIL_SMTP_USERNAME,
    pass: env.PROTONMAIL_SMTP_PASSWORD,
    ...BRIDGE_TLS,
  }),
);

await start();
