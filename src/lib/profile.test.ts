import { describe, expect, it } from "bun:test";
import { profileFields } from "../../shared/profile";

describe("profileFields", () => {
  it("joins the signed WorkOS claims that Convex exposes for Google users", () => {
    expect(
      profileFields({ given_name: "Grace", family_name: " Hopper " }),
    ).toEqual({ name: "Grace Hopper" });
    expect(profileFields({ given_name: null, family_name: 12 })).toEqual({});
  });

  it("prefers a trimmed full name over given and family names", () => {
    expect(
      profileFields({
        name: "  Grace Brewster Hopper  ",
        givenName: "Grace",
        familyName: "Hopper",
        email: "  grace@example.test  ",
      }),
    ).toEqual({ name: "Grace Brewster Hopper", email: "grace@example.test" });
  });

  it("joins trimmed given and family names from camelCase profile fields", () => {
    expect(
      profileFields({
        givenName: "  Grace ",
        familyName: " Hopper  ",
        email: " grace@example.test ",
      }),
    ).toEqual({ name: "Grace Hopper", email: "grace@example.test" });
  });

  it("uses given/family parts when name is blank", () => {
    expect(
      profileFields({
        name: "   ",
        givenName: " Grace ",
        familyName: " Hopper ",
        email: " grace@example.test ",
      }),
    ).toEqual({ name: "Grace Hopper", email: "grace@example.test" });
  });

  it("handles single and missing name parts without extra spaces", () => {
    expect(
      profileFields({
        givenName: " Grace ",
        familyName: "   ",
        email: " grace@example.test ",
      }),
    ).toEqual({ name: "Grace", email: "grace@example.test" });
    expect(profileFields({ familyName: " Hopper " })).toEqual({
      name: "Hopper",
    });
  });

  it("omits missing or blank fields with no anonymous fallback", () => {
    expect(profileFields({})).toStrictEqual({});
    expect(
      profileFields({ name: " ", givenName: " ", familyName: "", email: "  " }),
    ).toStrictEqual({});
    expect(profileFields({ email: " grace@example.test " })).toEqual({
      email: "grace@example.test",
    });
  });
});
