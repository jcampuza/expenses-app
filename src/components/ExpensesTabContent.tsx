import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  For,
  isPending,
  Loading,
  onSettled,
  Repeat,
  Show,
  untrack,
} from "solid-js";
import type { Accessor } from "solid-js";
import type { FunctionReturnType } from "convex/server";
import { Plus } from "lucide";
import ExpenseCard from "@/components/ExpenseCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { VisuallyHidden } from "@/components/ui/visually-hidden";
import { useScrollDirection } from "@/hooks/use-scroll-direction";
import { CATEGORY } from "@/lib/categories";
import { cn, parseExpenseDate } from "@/lib/utils";
import { Id } from "@convex/_generated/dataModel";
import { api } from "@convex/_generated/api";
import { createMutation, createQuery } from "@/lib/convex";
import { useCurrentUser } from "@/lib/current-user";
import { createPendingFn } from "@/lib/pending";
import { useToast } from "@/hooks/use-toast";
import { LoadingFormComponent } from "@/components/LoadingComponent";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { AddExpenseForm, type ExpenseFormValue } from "./AddExpenseForm";
import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonCard } from "@/components/Skeletons";
import { Icon } from "@/components/icons";
import {
  expensePageSize,
  expenseSearchLimit,
} from "../../shared/expenseSearch";

const SEARCH_DEBOUNCE_MS = 300;

const PAYER_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "mine", label: "You paid" },
  { value: "theirs", label: "They paid" },
] as const;

type PayerFilter = (typeof PAYER_FILTER_OPTIONS)[number]["value"];
type SharedExpenseSearchResult = FunctionReturnType<
  typeof api.expenses.searchSharedExpenses
>;
type SharedExpenseItem = SharedExpenseSearchResult["page"][number];
type ExpensePageCursors = Array<string | null>;

const FIRST_PAGE_CURSORS: ExpensePageCursors = [null];

type PaginationState = {
  key: string;
  cursors: ExpensePageCursors;
};

function PayerFilterButton(props: {
  option: (typeof PAYER_FILTER_OPTIONS)[number];
  payerFilter: Accessor<PayerFilter>;
  onSelect: (value: PayerFilter) => void;
}) {
  const selected = () => props.payerFilter() === props.option.value;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={selected() ? "true" : "false"}
      onClick={() => {
        props.onSelect(props.option.value);
      }}
      class={cn(
        "h-11 rounded-sm px-3 shadow-none hover:bg-background/80 hover:text-foreground sm:h-7",
        selected() && "bg-background text-foreground shadow-sm",
      )}
    >
      {props.option.label}
    </Button>
  );
}

function expenseDetails(item: SharedExpenseItem) {
  return {
    ...item.expense,
    id: item.expense._id,
    date: parseExpenseDate(item.expense.date),
    category: item.expense.category ?? null,
    balance: item.balance,
    splitEqually:
      item.expense.splitEqually ??
      (item.userAExpense.amountOwed > 0 && item.userBExpense.amountOwed > 0),
  };
}

function PaginationControls(props: {
  pageNumber: number;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <nav
      aria-label="Expense pagination"
      class="mt-4 flex items-center justify-between gap-3 pb-20 md:pb-0"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="h-11 sm:h-8"
        disabled={!props.canPrevious}
        onClick={() => props.onPrevious()}
      >
        Previous
      </Button>
      <span aria-live="polite" class="text-sm text-muted-foreground">
        Page {props.pageNumber}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="h-11 sm:h-8"
        disabled={!props.canNext}
        onClick={() => props.onNext()}
      >
        Next
      </Button>
    </nav>
  );
}

function ExpenseSearchResults(props: {
  connectionId: Id<"user_connections">;
  search: string;
  payer: PayerFilter;
  cursor: string | null;
  pageNumber: number;
  canPrevious: boolean;
  filterPending: boolean;
  onPrevious: () => void;
  onNext: (continueCursor: string) => void;
  onFirst: () => void;
  onLedgerChange: () => void;
  onDeleted: () => void;
}) {
  // Keep drafts alive when a remote write moves the card off this page.
  const [draft, setDraft] = createSignal<
    | (ReturnType<typeof expenseDetails> & {
        connectionId: Id<"user_connections">;
        otherUserId: Id<"users">;
      })
    | null
  >(null);
  const summary = createQuery(api.expenses.getSharedSummary, () => ({
    connectionId: props.connectionId,
  }));
  // Cursor boundaries refer to the ledger at the time they were collected.
  // Restart without moving focus when either participant changes the ledger.
  let seenVersion: number | undefined;
  createEffect(
    () => summary()?.ledgerVersion,
    (version) => {
      if (seenVersion !== undefined && version !== seenVersion)
        props.onLedgerChange();
      seenVersion = version;
    },
  );
  const results = createQuery(api.expenses.searchSharedExpenses, () => ({
    connectionId: props.connectionId,
    search: props.search,
    payer: props.payer,
    paginationOpts: {
      numItems: expensePageSize,
      cursor: props.cursor,
    },
  }));
  const loadingFallback = () => (
    <div
      role="status"
      class="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground"
    >
      Loading expenses...
    </div>
  );

  return (
    <Show when={summary()} fallback={loadingFallback()}>
      {(summaryResult) => (
        <Show when={results()} fallback={loadingFallback()}>
          {(result) => {
            const indexing = () => result().indexing;
            const hasItems = () => result().page.length > 0;
            const queryPending = () => isPending(() => results());
            const busy = () =>
              props.filterPending ||
              queryPending() ||
              result().ledgerVersion !== summaryResult().ledgerVersion;
            const canPrevious = () => !busy() && props.canPrevious;
            const canNext = () =>
              !busy() &&
              !result().isDone &&
              !indexing() &&
              result().continueCursor.length > 0 &&
              result().continueCursor !== props.cursor;
            const emptyMessage = () =>
              indexing()
                ? "Indexing expenses. Results will appear automatically."
                : props.pageNumber > 1
                  ? "This page is empty. Return to the first page."
                  : "No expenses match this view.";

            return (
              <div aria-busy={busy() ? "true" : "false"}>
                <VisuallyHidden>
                  <span role="status">
                    {busy() ? "Loading expenses..." : ""}
                  </span>
                </VisuallyHidden>
                <Show
                  when={hasItems()}
                  fallback={
                    <div class="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                      <p role="status">{emptyMessage()}</p>
                      <Show when={!indexing() && props.pageNumber > 1}>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          class="mt-3 h-11 sm:h-8"
                          disabled={busy()}
                          onClick={() => {
                            if (!busy()) props.onFirst();
                          }}
                        >
                          Return to first page
                        </Button>
                      </Show>
                    </div>
                  }
                >
                  <div
                    class={cn(
                      "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3",
                      busy() && "opacity-60",
                    )}
                  >
                    <For
                      each={result().page}
                      keyed={(item) => item.expense._id}
                    >
                      {(expenseItem) => (
                        <button
                          type="button"
                          class="w-full text-left disabled:cursor-wait"
                          disabled={busy()}
                          onClick={() => {
                            if (!busy())
                              setDraft({
                                ...expenseDetails(expenseItem()),
                                connectionId: props.connectionId,
                                otherUserId: summaryResult().user._id,
                              });
                          }}
                        >
                          <ExpenseItem {...expenseDetails(expenseItem())} />
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <Show
                  when={draft()?.connectionId === props.connectionId && draft()}
                  keyed
                >
                  {(item) => (
                    <EditExpenseDialog
                      {...item}
                      open
                      onOpenChange={(open) => {
                        if (!open) setDraft(null);
                      }}
                      onDeleted={props.onDeleted}
                    />
                  )}
                </Show>

                <PaginationControls
                  pageNumber={props.pageNumber}
                  canPrevious={canPrevious()}
                  canNext={canNext()}
                  onPrevious={() => {
                    if (!busy()) props.onPrevious();
                  }}
                  onNext={() => {
                    if (!busy()) props.onNext(result().continueCursor);
                  }}
                />
              </div>
            );
          }}
        </Show>
      )}
    </Show>
  );
}

export function ConnectionExpenseList(props: {
  connectionId: Id<"user_connections">;
}) {
  const [searchTerm, setSearchTerm] = createSignal("");
  const [debouncedSearch, setDebouncedSearch] = createSignal("");
  const [payerFilter, setPayerFilter] = createSignal<PayerFilter>("all");
  const trimmedSearch = () => debouncedSearch().trim();
  const filterPending = () => searchTerm().trim() !== trimmedSearch();
  const currentKey = createMemo(
    () => JSON.stringify([props.connectionId, trimmedSearch(), payerFilter()]),
    { name: "expenseQueryKey" },
  );
  const [pagination, setPagination] = createSignal<PaginationState>(() => ({
    key: currentKey(),
    cursors: FIRST_PAGE_CURSORS,
  }));
  const cursors = createMemo<ExpensePageCursors>(
    () => {
      const state = pagination();
      return state.key === currentKey() ? state.cursors : FIRST_PAGE_CURSORS;
    },
    { name: "expensePageCursors" },
  );
  const currentCursor = () => {
    const stack = cursors();
    return stack[stack.length - 1] ?? null;
  };
  let searchInput: HTMLInputElement | undefined;
  const focusSearch = () => {
    queueMicrotask(() => {
      queueMicrotask(() => {
        if (searchInput?.isConnected) {
          searchInput.focus({ preventScroll: true });
        }
      });
    });
  };

  createEffect(
    () => currentKey(),
    (key) => {
      if (untrack(() => pagination().key) !== key) {
        setPagination({ key, cursors: FIRST_PAGE_CURSORS });
      }
    },
  );

  createEffect(
    () => searchTerm(),
    (term) => {
      if (term === untrack(() => debouncedSearch())) return;

      const timeout = setTimeout(() => {
        setDebouncedSearch(term);
      }, SEARCH_DEBOUNCE_MS);

      return () => clearTimeout(timeout);
    },
  );

  onSettled(() => {
    const onKey = (event: KeyboardEvent) => {
      const isSlash =
        event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!isSlash) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(
          "input, textarea, select, [contenteditable='true'], [role='dialog']",
        )
      ) {
        return;
      }

      event.preventDefault();
      searchInput?.focus();
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const handlePrevious = () => {
    if (filterPending()) return;
    const stack = cursors();
    if (stack.length <= 1) return;
    searchInput?.scrollIntoView({ block: "center" });
    setPagination({
      key: currentKey(),
      cursors: stack.slice(0, -1),
    });
  };

  const handleNext = (continueCursor: string) => {
    if (filterPending()) return;
    const stack = cursors();
    const current = stack[stack.length - 1] ?? null;
    if (!continueCursor || continueCursor === current) return;
    searchInput?.scrollIntoView({ block: "center" });
    setPagination({
      key: currentKey(),
      cursors: [...stack, continueCursor],
    });
  };

  const handleFirst = () => {
    if (filterPending()) return;
    if (cursors().length <= 1) return;
    searchInput?.scrollIntoView({ block: "center" });
    setPagination({
      key: currentKey(),
      cursors: FIRST_PAGE_CURSORS,
    });
    focusSearch();
  };

  return (
    <>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div class="relative min-w-0 flex-1">
          <Input
            type="text"
            ref={(el) => {
              searchInput = el;
            }}
            name="search"
            value={searchTerm()}
            maxlength={expenseSearchLimit}
            placeholder="Search by name or category"
            aria-label="Search expenses"
            class="h-11 sm:h-9"
            onInput={(event) => setSearchTerm(event.currentTarget.value)}
          />
          <kbd class="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground md:block">
            /
          </kbd>
        </div>

        <div
          role="group"
          aria-label="Filter by payer"
          class="grid grid-cols-3 rounded-md bg-muted p-1 text-muted-foreground sm:w-auto"
        >
          <For each={PAYER_FILTER_OPTIONS}>
            {(option) => (
              <PayerFilterButton
                option={option}
                payerFilter={payerFilter}
                onSelect={setPayerFilter}
              />
            )}
          </For>
        </div>
      </div>

      <Separator class="my-4" />

      <Errored
        fallback={(_error, reset) => (
          <div class="space-y-4">
            <div
              role="alert"
              class="rounded-md border border-destructive/30 p-6 text-center text-sm"
            >
              <p class="font-medium text-destructive">
                Couldn't load expenses.
              </p>
              <p class="mt-1 text-muted-foreground">
                Try a narrower search or restart from the first page.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="mt-3 h-11 sm:h-8"
                onClick={() => {
                  setPagination({
                    key: currentKey(),
                    cursors: FIRST_PAGE_CURSORS,
                  });
                  reset();
                }}
              >
                Retry from first page
              </Button>
            </div>
          </div>
        )}
      >
        <Loading
          fallback={
            <div class="space-y-4">
              <div
                role="status"
                class="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground"
              >
                Loading expenses...
              </div>
            </div>
          }
        >
          <ExpenseSearchResults
            connectionId={props.connectionId}
            search={trimmedSearch()}
            payer={payerFilter()}
            cursor={currentCursor()}
            pageNumber={cursors().length}
            canPrevious={cursors().length > 1}
            filterPending={filterPending()}
            onPrevious={handlePrevious}
            onNext={handleNext}
            onFirst={handleFirst}
            onLedgerChange={() => {
              setPagination((state) =>
                state.cursors.length > 1
                  ? { ...state, cursors: FIRST_PAGE_CURSORS }
                  : state,
              );
            }}
            onDeleted={focusSearch}
          />
        </Loading>
      </Errored>

      <div class="fixed right-6 bottom-6 z-50 md:hidden">
        <AddExpenseDialogButton
          connectionId={props.connectionId}
          variant="mobile"
        />
      </div>
    </>
  );
}

export function AddExpenseDialogButton(props: {
  connectionId: Id<"user_connections">;
  variant?: "desktop" | "mobile";
}) {
  const [open, setOpen] = createSignal(false);
  const { toast } = useToast();
  const addExpense = createPendingFn(createMutation(api.expenses.addExpense));

  const handleSubmit = async (
    _event: SubmitEvent,
    values: ExpenseFormValue,
  ) => {
    const result = await addExpense.mutate({
      connectionId: props.connectionId,
      paidBy: values.paidBy,
      splitEqually: values.splitEqually,
      name: values.name,
      date: new Date().toISOString(),
      totalCost: values.totalCost,
      category: values.category,
      currency: values.currency,
    });
    if (result.ok) {
      setOpen(false);
      return;
    }
    toast({
      title: "Couldn't add expense",
      description: addExpense.error() ?? "An unknown error occurred",
      variant: "destructive",
    });
  };

  return (
    <Dialog open={open()} onOpenChange={setOpen}>
      <DialogTrigger>
        <ExpenseDialogButton variant={props.variant ?? "mobile"} />
      </DialogTrigger>

      <DialogContent>
        <VisuallyHidden>
          <DialogHeader>
            <DialogTitle>Add Expense</DialogTitle>
          </DialogHeader>
        </VisuallyHidden>

        <Loading fallback={<LoadingFormComponent />}>
          <ConnectionAddExpenseForm
            connectionId={props.connectionId}
            onSubmit={handleSubmit}
          />

          <div class="flex flex-col justify-end gap-3 sm:flex-row sm:gap-2">
            <DialogClose>
              <Button
                type="button"
                variant="outline"
                class="h-11 w-full sm:h-9 sm:w-auto"
              >
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              form="add-expense-form"
              disabled={addExpense.isPending()}
              aria-busy={addExpense.isPending() ? "true" : "false"}
              variant="default"
              class="h-11 w-full sm:h-9 sm:w-auto"
            >
              {addExpense.isPending() ? "Submitting..." : "Add expense"}
            </Button>
          </div>
        </Loading>
      </DialogContent>
    </Dialog>
  );
}

function ConnectionAddExpenseForm(props: {
  connectionId: Id<"user_connections">;
  onSubmit: (event: SubmitEvent, value: ExpenseFormValue) => void;
}) {
  const me = useCurrentUser();
  const summary = createQuery(api.expenses.getSharedSummary, () => ({
    connectionId: props.connectionId,
  }));

  return (
    <Show when={summary()}>
      {(shared) => (
        <AddExpenseForm
          id="add-expense-form"
          initialValues={{
            name: "",
            category: CATEGORY.None,
            totalCost: 0,
            currency: "USD",
            paidBy: me()._id,
            splitEqually: true,
          }}
          onSubmit={props.onSubmit}
          isNewExpense={true}
          currentUserId={me()._id}
          otherUserId={shared().user._id}
        />
      )}
    </Show>
  );
}

function ExpenseDialogButton(props: { variant: "desktop" | "mobile" }) {
  const { scrollDirection, isAtTop } = useScrollDirection();
  const showText = () =>
    scrollDirection() === "IDLE" ||
    scrollDirection() === "UP" ||
    (scrollDirection() === "DOWN" && isAtTop());

  return (
    <Show
      when={props.variant === "desktop"}
      fallback={
        <Button
          class={cn(
            "h-12 rounded-full shadow-lg transition-[width,padding,box-shadow] duration-75 ease-out hover:shadow-xl motion-reduce:transition-none",
            showText() ? "w-36 px-4" : "w-12 px-0",
          )}
        >
          <div class="flex items-center justify-center">
            <Icon icon={Plus} class="h-6 w-6 shrink-0" />
            <span
              class={cn(
                "overflow-hidden whitespace-nowrap transition-[max-width,margin,opacity] duration-75 ease-in-out motion-reduce:transition-none",
                showText()
                  ? "ml-2 max-w-[200px] opacity-100"
                  : "ml-0 max-w-0 opacity-0",
              )}
            >
              Add Expense
            </span>
          </div>
        </Button>
      }
    >
      <Button>Add Expense</Button>
    </Show>
  );
}

function ExpenseItem(props: {
  name: string;
  date: Date;
  updatedAt?: string;
  category: string | null;
  paidBy: Id<"users">;
  splitEqually: boolean;
  totalCost: number;
  originalCurrency?: string;
  originalTotalCost?: number;
  balance: number;
}) {
  const me = useCurrentUser();
  const details = () =>
    getWhoPaidExpenseDetails(
      me()._id,
      props.paidBy,
      props.splitEqually,
      props.balance,
    );
  return (
    <ExpenseCard
      name={props.name}
      date={props.date.toLocaleDateString()}
      updatedAt={props.updatedAt}
      category={props.category ?? CATEGORY.None}
      amount={Math.abs(props.balance)}
      totalCost={props.totalCost}
      originalCurrency={props.originalCurrency}
      originalTotalCost={props.originalTotalCost}
      whoPaid={details().whoPaid}
      whoOwes={details().whoOwes}
      isSplitEqually={details().isSplitEqually}
    />
  );
}

function getWhoPaidExpenseDetails(
  currentUserId: Id<"users">,
  paidBy: Id<"users">,
  splitEqually: boolean,
  balance: number,
): {
  whoPaid: "you" | "they";
  whoOwes: "you" | "they";
  isSplitEqually: boolean;
} {
  const currentUserPaid = paidBy === currentUserId;
  return {
    whoPaid: currentUserPaid ? "you" : "they",
    // Balance is computed server-side for the current user: positive means
    // they owe you, negative means you owe them. Prefer it over paidBy so a
    // briefly stale user id cannot invert the You owe / They owe tags.
    whoOwes:
      balance < 0
        ? "you"
        : balance > 0
          ? "they"
          : currentUserPaid
            ? "they"
            : "you",
    isSplitEqually: splitEqually,
  };
}

type EditExpenseDialogProps = ReturnType<typeof expenseDetails> & {
  otherUserId: Id<"users">;
  connectionId: Id<"user_connections">;
  onDeleted?: () => void;
};

function EditExpenseDialog(
  props: EditExpenseDialogProps & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
  },
) {
  // Capture the draft once when opening; live snapshots must not overwrite edits.
  const initialValues = untrack(() => ({
    name: props.name,
    category: props.category ?? CATEGORY.None,
    totalCost: props.originalTotalCost ?? props.totalCost,
    currency: props.originalCurrency ?? props.currency,
    exchangeRate: props.exchangeRate,
    conversionDate: props.conversionDate,
    paidBy: props.paidBy,
    splitEqually: props.splitEqually,
  }));
  const me = useCurrentUser();
  const { toast } = useToast();
  const formId = () => `edit-expense-form-${props.id}`;
  const updateExpense = createPendingFn(
    createMutation(api.expenses.updateExpense),
  );
  const deleteExpense = createPendingFn(
    createMutation(api.expenses.deleteExpense),
  );

  const handleDelete = () => {
    const confirmed = window.confirm(
      "Are you sure you want to delete this expense?",
    );
    if (!confirmed) return;
    const onDeleted = props.onDeleted;
    void (async () => {
      const result = await deleteExpense.mutate({ id: props.id });
      if (result.ok) {
        props.onOpenChange(false);
        onDeleted?.();
        return;
      }
      toast({
        title: "Couldn't delete expense",
        description: deleteExpense.error() ?? "An unknown error occurred",
        variant: "destructive",
      });
    })();
  };

  const actionIsInProgress = () =>
    updateExpense.isPending() || deleteExpense.isPending();

  const handleSubmit = (_event: SubmitEvent, value: ExpenseFormValue) => {
    void (async () => {
      const result = await updateExpense.mutate({
        connectionId: props.connectionId,
        paidBy: value.paidBy,
        splitEqually: value.splitEqually,
        id: props.id,
        name: value.name,
        totalCost: value.totalCost,
        category: value.category,
        currency: value.currency,
      });
      if (result.ok) {
        props.onOpenChange(false);
        return;
      }
      toast({
        title: "Couldn't save expense",
        description: updateExpense.error() ?? "An unknown error occurred",
        variant: "destructive",
      });
    })();
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <VisuallyHidden>
          <DialogHeader>
            <DialogTitle>Edit Expense</DialogTitle>
          </DialogHeader>
        </VisuallyHidden>

        <Loading fallback={<LoadingFormComponent />}>
          <AddExpenseForm
            id={formId()}
            initialValues={initialValues}
            onSubmit={handleSubmit}
            isNewExpense={false}
            currentUserId={me()._id}
            otherUserId={props.otherUserId}
          />

          <div class="flex flex-col justify-end gap-3 sm:flex-row sm:gap-2">
            <DialogClose>
              <Button
                type="button"
                variant="outline"
                disabled={actionIsInProgress()}
                aria-busy={actionIsInProgress() ? "true" : "false"}
                class="h-11 w-full sm:h-9 sm:w-auto"
              >
                Cancel
              </Button>
            </DialogClose>
            <Button
              variant="destructive"
              type="button"
              onClick={handleDelete}
              disabled={actionIsInProgress()}
              aria-busy={deleteExpense.isPending() ? "true" : "false"}
              class="h-11 w-full sm:h-9 sm:w-auto"
            >
              {deleteExpense.isPending() ? "Deleting..." : "Delete"}
            </Button>
            <Button
              type="submit"
              form={formId()}
              disabled={actionIsInProgress()}
              aria-busy={updateExpense.isPending() ? "true" : "false"}
              class="h-11 w-full sm:h-9 sm:w-auto"
            >
              {updateExpense.isPending() ? "Saving..." : "Save"}
            </Button>
          </div>
        </Loading>
      </DialogContent>
    </Dialog>
  );
}

export function ConnectionExpenseListSkeleton() {
  return (
    <div>
      <Skeleton class="h-9 w-full" />
      <div class="my-4" />
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        <Repeat count={6}>{() => <SkeletonCard />}</Repeat>
      </div>
    </div>
  );
}
