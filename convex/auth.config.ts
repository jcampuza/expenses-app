import { env } from "./_generated/server";
import type { AuthConfig } from "convex/server";
import { workosPreviewClientId } from "../shared/workos-preview";

const clientId = workosPreviewClientId(env.CONVEX_CLOUD_URL);

export default {
  providers: clientId
    ? [
        {
          type: "customJwt",
          issuer: `https://api.workos.com/user_management/${clientId}`,
          algorithm: "RS256",
          jwks: `https://api.workos.com/sso/jwks/${clientId}`,
        },
      ]
    : [
        {
          domain: env.NEXT_PUBLIC_CLERK_FRONTEND_API_URL,
          applicationID: "convex",
        },
      ],
} satisfies AuthConfig;
