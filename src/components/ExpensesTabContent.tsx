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
import { createMutation, createQuery, useConvex } from "@/lib/convex";
import { useCurrentUser } from "@/lib/current-user";
import { createPendingFn } from "@/lib/pending";
import { duplicateExpenseMessage } from "../../shared/expenseWrites";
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

function ScrollTrigger(props: { load: () => void }) {
  let marker!: HTMLDivElement;
  onSettled(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (marker.isConnected && entries.some((entry) => entry.isIntersecting))
          props.load();
      },
      {
        rootMargin: `0px 0px ${Math.min(600, Math.round(window.innerHeight / 2))}px 0px`,
      },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  });
  return (
    <div
      aria-hidden="true"
      class="h-px"
      ref={(el) => {
        marker = el;
      }}
    />
  );
}

type ExpenseFilters = {
  connectionId: Id<"user_connections">;
  search: string;
  payer: PayerFilter;
};

function ExpenseFeed(props: {
  filters: ExpenseFilters;
  first: SharedExpenseSearchResult;
  busy: boolean;
  edit: (item: SharedExpenseItem) => void;
}) {
  const client = useConvex();
  const [extra, setExtra] = createSignal<SharedExpenseSearchResult[]>([]);
  const [request, setRequest] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);
  const last = () => extra().at(-1) ?? props.first;
  const items = createMemo(() => [
    ...props.first.page,
    ...extra().flatMap((page) => page.page),
  ]);
  const more = () => !last().isDone && !props.first.indexing;
  const status = () => {
    if (props.busy) return "Loading expenses...";
    if (props.first.indexing)
      return "Indexing expenses. Results will appear automatically.";
    if (request()) return "Loading more expenses...";
    if (failed()) return "Couldn't load more expenses.";
    const count = items().length;
    if (more()) return `${count} expenses loaded`;
    if (!count) return "No expenses match this view.";
    return `${count} ${count === 1 ? "expense" : "expenses"}`;
  };
  const load = () => {
    if (props.busy || request() || !more()) return;
    setFailed(false);
    setRequest(last().continueCursor);
  };

  // Only the first page stays live. Each later request unsubscribes on
  // completion or when the filter/revision owning this feed is disposed.
  createEffect(
    () => request(),
    (cursor) => {
      if (!cursor) return;
      const filters = untrack(() => props.filters);
      const version = untrack(() => props.first.ledgerVersion);
      let active = true;
      const fail = () => {
        if (!active) return;
        active = false;
        setFailed(true);
        setRequest(null);
      };
      const append = (page: SharedExpenseSearchResult) => {
        if (!active) return;
        if (
          page.ledgerVersion !== version ||
          page.indexing ||
          (!page.isDone &&
            (!page.continueCursor || page.continueCursor === cursor))
        ) {
          fail();
          return;
        }
        active = false;
        setExtra((pages) => [...pages, page]);
        setRequest(null);
      };
      const subscription = client.onUpdate(
        api.expenses.searchSharedExpenses,
        {
          ...filters,
          paginationOpts: { numItems: expensePageSize, cursor },
        },
        append,
        fail,
      );
      return () => {
        active = false;
        subscription.unsubscribe();
      };
    },
  );

  return (
    <>
      <div
        aria-busy={request() || props.busy ? "true" : "false"}
        class={cn(
          "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3",
          props.busy && "opacity-60",
        )}
      >
        <For each={items()} keyed={(item) => item.expense._id}>
          {(item) => (
            <button
              type="button"
              class="w-full text-left [contain-intrinsic-block-size:auto_140px] [content-visibility:auto] disabled:cursor-wait"
              disabled={props.busy}
              onClick={() => {
                if (!props.busy) props.edit(item());
              }}
            >
              <ExpenseItem {...expenseDetails(item())} />
            </button>
          )}
        </For>
      </div>
      <div class="mt-4 space-y-2 pb-20 text-center text-sm text-muted-foreground md:pb-4">
        <p role="status">{status()}</p>
        <Show when={more()}>
          <Show when={!props.busy && !request() && !failed()}>
            <ScrollTrigger load={load} />
          </Show>
          <Button
            type="button"
            variant="outline"
            class="h-11"
            disabled={props.busy || !!request()}
            onClick={load}
          >
            {failed() ? "Retry loading more" : "Load more expenses"}
          </Button>
        </Show>
      </div>
    </>
  );
}

function ExpenseSearchResults(props: {
  connectionId: Id<"user_connections">;
  search: string;
  payer: PayerFilter;
  filterPending: boolean;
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
  const filters = createMemo(() => ({
    connectionId: props.connectionId,
    search: props.search,
    payer: props.payer,
  }));
  const results = createQuery(api.expenses.searchSharedExpenses, () => ({
    ...filters(),
    paginationOpts: {
      numItems: expensePageSize,
      cursor: null,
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
            const queryPending = () => isPending(() => results());
            const busy = () =>
              props.filterPending ||
              queryPending() ||
              result().ledgerVersion !== summaryResult().ledgerVersion;
            return (
              <>
                <Show
                  keyed
                  when={JSON.stringify([
                    filters(),
                    result().ledgerVersion,
                    result().continueCursor,
                  ])}
                >
                  {(_key) => (
                    <ExpenseFeed
                      filters={filters()}
                      first={result()}
                      busy={busy()}
                      edit={(item) =>
                        setDraft({
                          ...expenseDetails(item),
                          connectionId: props.connectionId,
                          otherUserId: summaryResult().user._id,
                        })
                      }
                    />
                  )}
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
              </>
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
                Try a narrower search or reload the list.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="mt-3 h-11 sm:h-8"
                onClick={() => {
                  reset();
                }}
              >
                Retry loading expenses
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
            filterPending={filterPending()}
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
  let attempt: { input: string; date: string; requestId: string } | undefined;
  let submitting = false;

  const handleSubmit = async (
    _event: SubmitEvent,
    values: ExpenseFormValue,
  ) => {
    if (submitting) return;
    const input = JSON.stringify([props.connectionId, values]);
    if (attempt?.input !== input)
      attempt = {
        input,
        date: new Date().toISOString(),
        requestId: crypto.randomUUID(),
      };
    const args = {
      ...values,
      connectionId: props.connectionId,
      date: attempt.date,
      requestId: attempt.requestId,
    };
    submitting = true;
    try {
      let result = await addExpense.mutate(args);
      if (!result.ok && result.error === duplicateExpenseMessage) {
        if (!attempt) {
          toast({
            title: "Expense not added",
            description:
              "A matching expense already exists. Review it before trying again.",
          });
          return;
        }
        if (!window.confirm(duplicateExpenseMessage)) return;
        result = await addExpense.mutate({ ...args, allowDuplicate: true });
      }
      if (result.ok) {
        if (!attempt) toast({ title: "Expense added" });
        attempt = undefined;
        setOpen(false);
        return;
      }
      toast({
        title: "Couldn't add expense",
        description: result.error,
        variant: "destructive",
      });
    } finally {
      submitting = false;
    }
  };

  return (
    <Dialog
      open={open()}
      onOpenChange={(next) => {
        if (next && submitting) {
          toast({ title: "Your previous expense is still submitting." });
          return;
        }
        if (!next) attempt = undefined;
        setOpen(next);
      }}
    >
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
          <fieldset disabled={addExpense.isPending()} class="min-w-0">
            <ConnectionAddExpenseForm
              connectionId={props.connectionId}
              onSubmit={handleSubmit}
            />
          </fieldset>
          <Show when={addExpense.isPending()}>
            <p role="status" class="text-sm text-muted-foreground">
              You can close this dialog. Submission will continue in the
              background.
            </p>
          </Show>

          <div class="flex flex-col justify-end gap-3 sm:flex-row sm:gap-2">
            <DialogClose>
              <Button
                type="button"
                variant="outline"
                class="h-11 w-full sm:h-9 sm:w-auto"
              >
                {addExpense.isPending() ? "Close dialog" : "Cancel"}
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
  const expectedRevision = untrack(() => props.revision ?? 0);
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
      const result = await deleteExpense.mutate({
        id: props.id,
        expectedRevision,
      });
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
        expectedRevision,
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
