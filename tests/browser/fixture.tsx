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

const params = new URLSearchParams(window.location.search);
const me = params.get("user") === "other" ? "other" : "me";
const other = me === "me" ? "other" : "me";
const otherName = me === "me" ? "Other" : "Me";
const BALANCE = 5;
const totalBalance = me === "me" ? BALANCE : -BALANCE;

function makeItem(
  _id: string,
  name: string,
  paidBy: string,
  extra: {
    category?: string;
    originalCurrency?: string;
    originalTotalCost?: number;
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

let currenciesPending = params.has("pendingCurrencies");
let searchHold = false;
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
  return { user, totalBalance };
}

type SearchArgs = {
  search?: string;
  payer?: "all" | "mine" | "theirs";
  paginationOpts?: { numItems?: number; cursor?: string | null };
};

function searchSharedExpenses(args: SearchArgs) {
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
    case "expenses:getSharedExpenses":
      return clone({ ...sharedSummary(), items: sharedItems });
  }
}

const [lastMutation, setLastMutation] = createSignal<unknown>(null);
const fixtureWindow = window as unknown as { __fixtureSearchArgs?: unknown };
const listeners = new Set<{
  name: string;
  args: unknown;
  callback: (value: unknown) => void;
}>();
const client = {
  async mutation(mutation: FunctionReference<"mutation">, args: unknown) {
    const name = getFunctionName(mutation);
    setLastMutation({ name, args });
    if (name === "expenses:deleteExpense") {
      const { id } = args as { id?: string };
      sharedItems = sharedItems.filter((item) => item.expense._id !== id);
      notify();
    }
    return null;
  },
  onUpdate(
    query: FunctionReference<"query">,
    args: unknown,
    callback: (value: unknown) => void,
  ) {
    const name = getFunctionName(query);
    const storedArgs = clone(args ?? {});
    if (name === "expenses:searchSharedExpenses") {
      fixtureWindow.__fixtureSearchArgs = storedArgs;
    }
    const listener = { name, args: storedArgs, callback };
    listeners.add(listener);
    const held = () => searchHold && name === "expenses:searchSharedExpenses";
    return {
      getCurrentValue: () =>
        held() ? undefined : queryValue(name, storedArgs),
      unsubscribe: () => listeners.delete(listener),
    };
  },
} as unknown as ConvexClient;

function notify(name?: string) {
  for (const listener of listeners) {
    if (name && listener.name !== name) continue;
    if (searchHold && listener.name === "expenses:searchSharedExpenses") {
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

window.addEventListener("fixture:hold-search", () => {
  searchHold = true;
});

window.addEventListener("fixture:resolve-search", () => {
  searchHold = false;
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
