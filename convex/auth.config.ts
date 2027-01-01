import { env } from "./_generated/server";
import type { AuthConfig } from "convex/server";
import {
  dualClientId,
  workosIssuer,
  workosPreviewClientId,
} from "../shared/workos-preview";

const standalone = workosPreviewClientId(env.CONVEX_CLOUD_URL);
const clientId = standalone ?? dualClientId(env.CONVEX_CLOUD_URL);
const providers: AuthConfig["providers"] = [];

if (!standalone)
  providers.push({
    domain: env.NEXT_PUBLIC_CLERK_FRONTEND_API_URL,
    applicationID: "convex",
  });
if (clientId)
  providers.push({
    type: "customJwt",
    issuer: workosIssuer(clientId),
    algorithm: "RS256",
    jwks: `https://api.workos.com/sso/jwks/${clientId}`,
  });

export default { providers } satisfies AuthConfig;
