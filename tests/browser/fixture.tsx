import { createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { createRouter, useNavigate, useParams } from "@solidjs/router";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ConvexClient } from "convex/browser";
import type { Id } from "../../convex/_generated/dataModel";
import { ConvexProvider } from "@/lib/convex";
import { CurrentUserProvider } from "@/lib/current-user";
import { ConnectionsPageHeader } from "@/components/ConnectionPageHeader";
import {
  AddExpenseDialogButton,
  ConnectionExpenseList,
} from "@/components/ExpensesTabContent";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import "@/styles/globals.css";
import { expensePageSize as PAGE_SIZE } from "../../shared/expenseSearch";
import { calculateExpenseAmounts } from "../../shared/expenseAmounts";
import { ConvexError } from "convex/values";
import { duplicateExpenseMessage } from "../../shared/expenseWrites";

const params = new URLSearchParams(window.location.search);
const me = params.get("user") === "other" ? "other" : "me";
const other = me === "me" ? "other" : "me";
const otherName = me === "me" ? "Other" : "Me";
const BALANCE = 5;
const totalBalance = me === "me" ? BALANCE : -BALANCE;
let summaryTotalBalance = totalBalance;
let ledgerVersion = 0;

function makeItem(
  _id: string,
  name: string,
  paidBy: string,
  extra: {
    category?: string;
    originalCurrency?: string;
    originalTotalCost?: number;
    updatedAt?: string;
    revision?: number;
    splitEqually?: boolean;
  } = {},
) {
  return {
    expense: {
      _id,
      name,
      totalCost: 10,
      currency: "USD",
      date: "2026-09-01",
      paidBy,
      category: "Food",
      ...extra,
    },
    userAExpense: { userId: "me", amountOwed: BALANCE },
    userBExpense: { userId: "other", amountOwed: BALANCE },
    balance: totalBalance,
  };
}

type SharedExpenseItem = ReturnType<typeof makeItem>;

const defaultItems: SharedExpenseItem[] = [
  makeItem("expense-1", "Coffee", "me", {
    revision: 3,
    category: "Coffee",
    ...(params.has("mxn")
      ? { originalCurrency: "MXN", originalTotalCost: 150 }
      : {}),
  }),
];

const pagedCount = params.has("paged")
  ? Number(params.get("paged")) || PAGE_SIZE * 2
  : 0;
let sharedItems: SharedExpenseItem[] = pagedCount
  ? Array.from({ length: pagedCount }, (_, index) => {
      const number = index + 1;
      return makeItem(
        `expense-${number}`,
        `Expense ${String(number).padStart(2, "0")}`,
        number <= PAGE_SIZE && number % 2 === 1 ? "me" : "other",
      );
    })
  : defaultItems;

let nextExpenseId =
  sharedItems.reduce((max, item) => {
    const match = /^expense-(\d+)$/.exec(item.expense._id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0) + 1;
let currenciesPending = params.has("pendingCurrencies");
let searchHold = false;
let indexing = params.has("indexing");
let searchError = params.has("searchError");
const supportedCurrencies = [
  { currency: "USD", rate: 1, date: "2026-09-01" },
  { currency: "MXN", rate: 15, date: "2026-09-01" },
];
const currentUser = { _id: me, name: me === "me" ? "Me" : "Other" };

function clone<T>(value: T): T {
  return structuredClone(value);
}

function sharedSummary() {
  const user: { _id?: string; name: string } = { _id: other, name: otherName };
  if (params.has("legacyUser")) delete user._id;
  return { user, totalBalance: summaryTotalBalance, ledgerVersion };
}

function currencyRate(currency: string) {
  const supported = supportedCurrencies.find(
    (entry) => entry.currency === currency,
  );
  if (!supported)
    throw new Error(`Exchange rate not available for ${currency}`);
  return supported;
}

function makeSyntheticItem(
  expense: SharedExpenseItem["expense"],
  splitEqually: boolean,
): SharedExpenseItem {
  const paidByMe = expense.paidBy === me;
  const mine = calculateExpenseAmounts(
    expense.totalCost,
    splitEqually,
    paidByMe,
  );
  const theirs = calculateExpenseAmounts(
    expense.totalCost,
    splitEqually,
    !paidByMe,
  );
  return {
    expense: { ...expense, splitEqually },
    userAExpense: { userId: me, ...mine },
    userBExpense: { userId: other, ...theirs },
    balance: mine.amountPaid - mine.amountOwed,
  };
}

type SearchArgs = {
  search?: string;
  payer?: "all" | "mine" | "theirs";
  paginationOpts?: { numItems?: number; cursor?: string | null };
};

function searchSharedExpenses(args: SearchArgs) {
  if (indexing)
    return {
      page: [],
      isDone: true,
      continueCursor: "",
      indexing: true,
      ledgerVersion,
    };
  const search = (args.search ?? "").trim().toLowerCase();
  const payer = args.payer ?? "all";
  const items = sharedItems.filter((item) => {
    const paidByMe = item.expense.paidBy === me;
    return (
      (payer === "all" || (payer === "mine") === paidByMe) &&
      `${item.expense.name} ${item.expense.category}`
        .toLowerCase()
        .includes(search)
    );
  });
  const offset = Number(args.paginationOpts?.cursor ?? 0);
  const size = args.paginationOpts?.numItems ?? PAGE_SIZE;
  const page = items.slice(offset, offset + size);
  return {
    page,
    isDone: offset + page.length >= items.length,
    continueCursor: String(offset + page.length),
    indexing: false,
    ledgerVersion,
  };
}

function queryValue(name: string, args: unknown) {
  switch (name) {
    case "user:getCurrentUserAuthenticated":
      return clone(currentUser);
    case "exchangeRates:getSupportedCurrencies":
      return currenciesPending ? undefined : clone(supportedCurrencies);
    case "expenses:getSharedSummary":
      return clone(sharedSummary());
    case "expenses:searchSharedExpenses":
      return clone(searchSharedExpenses(args as SearchArgs));
  }
}

const [lastMutation, setLastMutation] = createSignal<unknown>(null);
const fixtureWindow = window as unknown as {
  __fixtureSearchArgs?: unknown;
  __searchSubscriptions: number;
  __searchRequests: number;
};
fixtureWindow.__searchSubscriptions = 0;
fixtureWindow.__searchRequests = 0;
let failAppend = params.has("failAppend");
const listeners = new Set<{
  name: string;
  args: unknown;
  callback: (value: unknown) => void;
  onError?: (error: Error) => void;
}>();
const client = {
  async mutation(mutation: FunctionReference<"mutation">, args: unknown) {
    const name = getFunctionName(mutation);
    setLastMutation({ name, args });
    if (params.has("holdAdd") && name === "expenses:addExpense") {
      await new Promise<void>((resolve) =>
        window.addEventListener("fixture:finish-add", () => resolve(), {
          once: true,
        }),
      );
      params.delete("holdAdd");
    }
    if (
      params.has("duplicate") &&
      name === "expenses:addExpense" &&
      !(args as { allowDuplicate?: boolean }).allowDuplicate
    )
      throw new ConvexError(duplicateExpenseMessage);
    if (name.startsWith("expenses:")) ledgerVersion++;
    if (name === "expenses:addExpense" || name === "expenses:updateExpense") {
      const input = args as {
        id?: string;
        name: string;
        date?: string;
        totalCost: number;
        currency: string;
        category?: string;
        paidBy: string;
        splitEqually: boolean;
      };
      const prior = sharedItems.find((item) => item.expense._id === input.id);
      if (input.id && !prior) throw new Error("Missing fixture expense");
      let finalTotalCost = input.totalCost;
      let original: { originalCurrency?: string; originalTotalCost?: number } =
        {};
      if (input.currency !== "USD") {
        const rate = currencyRate(input.currency);
        finalTotalCost = input.totalCost / rate.rate;
        original = {
          originalCurrency: input.currency,
          originalTotalCost: input.totalCost,
        };
      }
      const expense: SharedExpenseItem["expense"] = {
        _id: input.id ?? `expense-${nextExpenseId++}`,
        name: input.name,
        totalCost: finalTotalCost,
        currency: "USD",
        date: input.date ?? prior?.expense.date ?? "2026-09-01",
        paidBy: input.paidBy,
        category: input.category ?? "Food",
        ...original,
      };
      const item = makeSyntheticItem(expense, input.splitEqually);
      sharedItems = prior
        ? sharedItems.map((row) => (row === prior ? item : row))
        : [item, ...sharedItems];
      summaryTotalBalance += item.balance - (prior?.balance ?? 0);
      notify();
      return prior ? { expense: clone(item.expense) } : clone(item.expense);
    }
    if (name === "expenses:deleteExpense") {
      const { id } = args as { id?: string };
      const existing = sharedItems.find((item) => item.expense._id === id);
      if (existing) {
        summaryTotalBalance -= existing.balance;
        sharedItems = sharedItems.filter((item) => item.expense._id !== id);
        notify();
      }
      return { success: true };
    }
    return null;
  },
  onUpdate(
    query: FunctionReference<"query">,
    args: unknown,
    callback: (value: unknown) => void,
    onError?: (error: Error) => void,
  ) {
    const name = getFunctionName(query);
    const storedArgs = clone(args ?? {});
    if (name === "expenses:searchSharedExpenses") {
      fixtureWindow.__fixtureSearchArgs = storedArgs;
      fixtureWindow.__searchSubscriptions++;
      fixtureWindow.__searchRequests++;
    }
    const listener = { name, args: storedArgs, callback, onError };
    listeners.add(listener);
    if (
      name === "expenses:searchSharedExpenses" &&
      !searchError &&
      !searchHold
    ) {
      queueMicrotask(() => {
        if (!listeners.has(listener)) return;
        if (failAppend && (storedArgs as SearchArgs).paginationOpts?.cursor) {
          failAppend = false;
          onError?.(new Error("Append failed"));
          return;
        }
        if (!searchHold && !searchError) callback(queryValue(name, storedArgs));
      });
    }
    if (name === "expenses:searchSharedExpenses" && searchError) {
      onError?.(new Error("Simulated search query failure"));
    }
    const unavailable = () =>
      listener.name === "expenses:searchSharedExpenses" &&
      (searchHold || searchError);
    return {
      getCurrentValue: () =>
        unavailable() ? undefined : queryValue(name, storedArgs),
      unsubscribe: () => {
        if (
          listeners.delete(listener) &&
          name === "expenses:searchSharedExpenses"
        )
          fixtureWindow.__searchSubscriptions--;
      },
    };
  },
} as unknown as ConvexClient;

function notify(name?: string) {
  for (const listener of listeners) {
    if (name && listener.name !== name) continue;
    if (searchHold && listener.name === "expenses:searchSharedExpenses") {
      continue;
    }
    if (searchError && listener.name === "expenses:searchSharedExpenses") {
      listener.onError?.(new Error("Simulated search query failure"));
      continue;
    }
    const value = queryValue(listener.name, listener.args);
    if (value !== undefined) listener.callback(clone(value));
  }
}

window.addEventListener("fixture:resolve-currencies", () => {
  currenciesPending = false;
  notify("exchangeRates:getSupportedCurrencies");
});

window.addEventListener("fixture:remote-insert", () => {
  sharedItems.unshift(makeItem("remote", "Remote purchase", me));
  ledgerVersion++;
  summaryTotalBalance += BALANCE;
  notify();
});

window.addEventListener("fixture:hold-search", () => {
  searchHold = true;
});

window.addEventListener("fixture:fail-search", () => {
  searchError = true;
  notify("expenses:searchSharedExpenses");
});

window.addEventListener("fixture:resolve-search", () => {
  searchHold = false;
  indexing = false;
  searchError = false;
  notify("expenses:searchSharedExpenses");
});

// Deliver a fresh server-shaped object graph without touching the open form.
window.addEventListener("fixture:refresh", () => {
  sharedItems = sharedItems.map((item, index) =>
    index === 0
      ? { ...item, expense: { ...item.expense, name: "Updated coffee" } }
      : item,
  );
  notify();
});

function Fixture() {
  const [alertOpen, setAlertOpen] = createSignal(false);
  const navigate = useNavigate();
  return (
    <main class="p-8">
      <a href="/tests/browser/detail/person%20two">Open route</a>
      <button onClick={() => navigate("/tests/browser/detail/three")}>
        Navigate to route
      </button>
      <button id="background">Background control</button>
      <Dialog>
        <DialogTrigger>
          <button>Open dialog</button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Test dialog</DialogTitle>
          <DialogDescription>Test description</DialogDescription>
          <label>
            Draft
            <input />
          </label>
          <DialogClose>
            <button>Done</button>
          </DialogClose>
        </DialogContent>
      </Dialog>
      <button onClick={() => setAlertOpen(true)}>Open alert</button>
      <AlertDialog open={alertOpen()} onOpenChange={setAlertOpen}>
        <AlertDialogContent>
          <AlertDialogTitle>Confirm action</AlertDialogTitle>
          <AlertDialogDescription>
            This needs confirmation.
          </AlertDialogDescription>
          <AlertDialogCancel>Cancel action</AlertDialogCancel>
          <AlertDialogAction onClick={() => setAlertOpen(false)}>
            Confirm
          </AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>
      <ConvexProvider client={client}>
        <CurrentUserProvider>
          <ConnectionsPageHeader
            connectionId={"connection-1" as Id<"user_connections">}
          />
          <div class="hidden md:block">
            <AddExpenseDialogButton
              connectionId={"connection-1" as Id<"user_connections">}
              variant="desktop"
            />
          </div>
          <ConnectionExpenseList
            connectionId={"connection-1" as Id<"user_connections">}
          />
        </CurrentUserProvider>
      </ConvexProvider>
      <output id="last-mutation">{JSON.stringify(lastMutation())}</output>
    </main>
  );
}

function RouteDetail() {
  const params = useParams();
  return (
    <main>
      <p>Route ID: {params.id}</p>
      <a href="/tests/browser/index.html">Back to fixture</a>
    </main>
  );
}

const Router = createRouter({
  routes: [
    { path: "/tests/browser/index.html", component: Fixture },
    { path: "/tests/browser/detail/:id", component: RouteDetail },
  ],
});
render(() => <Router />, document.getElementById("root")!);
