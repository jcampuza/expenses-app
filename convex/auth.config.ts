import { env } from "./_generated/server";
import type { AuthConfig } from "convex/server";
import { workosClientId, workosIssuer } from "../shared/workos";

const clientId = workosClientId(env.CONVEX_CLOUD_URL);
export default {
  providers: [
    {
      type: "customJwt",
      issuer: workosIssuer(clientId),
      algorithm: "RS256",
      jwks: `https://api.workos.com/sso/jwks/${clientId}`,
    },
  ],
} satisfies AuthConfig;
