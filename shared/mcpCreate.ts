import { z } from "zod";
import { searchInput } from "./mcpSearch.js";

export const previewInput = z.strictObject({
  person: searchInput.shape.person,
  name: z.string().trim().min(1).max(160),
  date: z.iso.date().describe("Calendar date YYYY-MM-DD. Ask if unclear."),
  totalUSD: z
    .number()
    .positive()
    .max(1_000_000)
    .refine(
      (n) => Math.round(n * 100) / 100 === n,
      "Use at most two decimal places",
    ),
  payer: z
    .enum(["mine", "theirs"])
    .describe("mine: the user paid; theirs: the other person paid"),
  splitEqually: z
    .boolean()
    .describe(
      "True splits equally; false means the non-payer owes the entire amount.",
    ),
});
const previewToken = z.string().regex(/^\d{13}\.\d{1,16}\.[A-Za-z0-9_-]{43}$/);
export const confirmInput = previewInput.extend({
  previewToken,
  confirmed: z
    .literal(true)
    .describe("Only after explicit user approval of this preview."),
});
export const previewOutput = previewInput.extend({
  myShareUSD: z.number(),
  previewToken,
  expiresAt: z.string(),
});
export const createOutput = previewInput.extend({
  myShareUSD: z.number(),
  recorded: z.literal(true),
});
