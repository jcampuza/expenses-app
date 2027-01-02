import { z } from "zod";
import { expensePageSize, expenseSearchLimit } from "./expenseSearch.js";

export const searchInput = z.strictObject({
  person: z.string().trim().min(1).max(160),
  search: z.string().trim().max(expenseSearchLimit).optional(),
  payer: z.enum(["all", "mine", "theirs"]).optional(),
  limit: z.number().int().min(1).max(expensePageSize).optional(),
  next: z
    .strictObject({
      cursor: z.string().min(1).max(8192),
      ledgerVersion: z.number().int().nonnegative(),
    })
    .optional(),
});

export const searchOutput = z.strictObject({
  expenses: z
    .array(
      z.strictObject({
        name: z.string(),
        date: z.string(),
        category: z.string().nullable(),
        payer: z.enum(["mine", "theirs"]),
        totalUSD: z.number(),
        myShareUSD: z.number(),
        original: z
          .strictObject({ amount: z.number(), currency: z.string() })
          .nullable(),
      }),
    )
    .max(expensePageSize),
  next: searchInput.shape.next.unwrap().nullable(),
});
