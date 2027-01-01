export const productionUrl = "https://dutiful-elk-562.convex.cloud";
export const previewUrl = "https://blessed-cuttlefish-661.convex.cloud";
export const mcpTrialUrl = "https://hearty-emu-857.convex.cloud";

export function workosClientId(convexUrl: string) {
  if (convexUrl === productionUrl) return "client_01MB9BD33SFB1CR4S0BW8KVHNV";
  if (
    convexUrl === previewUrl ||
    convexUrl === mcpTrialUrl ||
    convexUrl === "https://fantastic-gnu-547.convex.cloud"
  )
    return "client_01MB95ESS8BAX00A0EJWF3CHGQ";
  throw new Error("Unknown WorkOS deployment");
}

export function workosIssuer(clientId: string) {
  return `https://api.workos.com/user_management/${clientId}`;
}
