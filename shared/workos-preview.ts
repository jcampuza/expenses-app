const stagingClientId = "client_01MB95ESS8BAX00A0EJWF3CHGQ";

export function workosPreviewClientId(convexUrl: string) {
  return convexUrl === "https://blessed-cuttlefish-661.convex.cloud"
    ? stagingClientId
    : null;
}

// Only this disposable backend may trust both development issuers.
export const rehearsalUrl = "https://lovely-donkey-910.convex.cloud";
export function dualClientId(convexUrl: string) {
  return convexUrl === rehearsalUrl ? stagingClientId : null;
}

export function workosIssuer(clientId: string) {
  return `https://api.workos.com/user_management/${clientId}`;
}
