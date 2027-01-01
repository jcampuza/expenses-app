import { expect, test } from "bun:test";
import { resolveAuthProvider } from "./rollout";

test("pilot opt-in survives the callback but cannot override cutover or rollback", () => {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  };
  expect(resolveAuthProvider("pilot", "", storage)).toBe("clerk");
  expect(resolveAuthProvider("pilot", "?auth=workos", storage)).toBe("workos");
  expect(resolveAuthProvider("pilot", "?code=test", storage)).toBe("workos");
  expect(resolveAuthProvider("pilot", "?auth=clerk", storage)).toBe("clerk");
  expect(resolveAuthProvider("workos", "?auth=clerk", storage)).toBe("workos");
  expect(resolveAuthProvider("clerk", "?auth=workos", storage)).toBe("clerk");
  expect(resolveAuthProvider("pilot", "", storage)).toBe("clerk");
});
