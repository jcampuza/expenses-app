function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function profileFields(identity: {
  name?: string;
  givenName?: string;
  familyName?: string;
  given_name?: unknown;
  family_name?: unknown;
  email?: string;
}) {
  const name =
    text(identity.name) ||
    [
      text(identity.givenName) || text(identity.given_name),
      text(identity.familyName) || text(identity.family_name),
    ]
      .filter(Boolean)
      .join(" ");
  const email = text(identity.email);
  return { ...(name && { name }), ...(email && { email }) };
}
