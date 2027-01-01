const stagingClientId = "client_01MB95ESS8BAX00A0EJWF3CHGQ";

export function workosPreviewClientId(convexUrl: string) {
  return convexUrl === "https://blessed-cuttlefish-661.convex.cloud"
    ? stagingClientId
    : null;
}

export const productionUrl = "https://dutiful-elk-562.convex.cloud";
export const rehearsalUrl = "https://lovely-donkey-910.convex.cloud";
export function dualClientId(convexUrl: string) {
  if (convexUrl === productionUrl) return "client_01MB9BD33SFB1CR4S0BW8KVHNV";
  return convexUrl === rehearsalUrl ? stagingClientId : null;
}

export function workosIssuer(clientId: string) {
  return `https://api.workos.com/user_management/${clientId}`;
}
