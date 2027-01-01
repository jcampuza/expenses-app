/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as balances from "../balances.js";
import type * as connections from "../connections.js";
import type * as crons from "../crons.js";
import type * as exchangeRates from "../exchangeRates.js";
import type * as expenseIndex from "../expenseIndex.js";
import type * as expenses from "../expenses.js";
import type * as helpers from "../helpers.js";
import type * as http from "../http.js";
import type * as invitations from "../invitations.js";
import type * as ledger from "../ledger.js";
import type * as mcp from "../mcp.js";
import type * as queries from "../queries.js";
import type * as user from "../user.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  balances: typeof balances;
  connections: typeof connections;
  crons: typeof crons;
  exchangeRates: typeof exchangeRates;
  expenseIndex: typeof expenseIndex;
  expenses: typeof expenses;
  helpers: typeof helpers;
  http: typeof http;
  invitations: typeof invitations;
  ledger: typeof ledger;
  mcp: typeof mcp;
  queries: typeof queries;
  user: typeof user;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
