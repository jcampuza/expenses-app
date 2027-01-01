import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { Input, Select } from "@/components/ui/input";
import { NumberInput } from "@/components/NumberInput";
import { Label } from "@/components/ui/label";
import { CATEGORIES, suggestCategory } from "@/lib/categories";
import { cn, formatDollars, parseExpenseDate } from "@/lib/utils";
import { Id } from "@convex/_generated/dataModel";
import { api } from "@convex/_generated/api";
import { createQuery } from "@/lib/convex";

export type ExpenseFormValue = {
  name: string;
  totalCost: number;
  category: string;
  currency: string;
  paidBy: Id<"users">;
  splitEqually: boolean;
};

export function AddExpenseForm(props: {
  initialValues: {
    name: string;
    category: string;
    totalCost: number;
    currency: string;
    exchangeRate?: number;
    conversionDate?: string;
    paidBy: Id<"users">;
    splitEqually: boolean;
  };
  id: string;
  onSubmit: (event: SubmitEvent, value: ExpenseFormValue) => void;
  ref?: (el: HTMLFormElement) => void;
  isNewExpense?: boolean;
  class?: string;
  currentUserId: Id<"users">;
  otherUserId: Id<"users">;
}) {
  let isManualSelection = false;
  // Start a draft once; subscription updates must not reset user edits.
  const initialValues = untrack(() => ({ ...props.initialValues }));
  const [name, setName] = createSignal(initialValues.name);
  const [category, setCategory] = createSignal(initialValues.category);
  const [payer, setPayer] = createSignal(
    untrack(() =>
      initialValues.paidBy === props.currentUserId
        ? "you"
        : initialValues.paidBy === props.otherUserId
          ? "them"
          : "",
    ),
  );
  const [splitEqually, setSplitEqually] = createSignal(
    initialValues.splitEqually,
  );
  const [selectedCurrency, setSelectedCurrency] = createSignal(
    initialValues.currency,
  );
  const [totalCost, setTotalCost] = createSignal(
    initialValues.totalCost === 0 && untrack(() => props.isNewExpense)
      ? ""
      : initialValues.totalCost.toString(),
  );

  const supportedCurrencies = createQuery(
    api.exchangeRates.getSupportedCurrencies,
  );
  const currencies = createMemo(() => supportedCurrencies() ?? []);
  const currenciesPending = () => supportedCurrencies() === undefined;
  const exchangeRate = createMemo(() => {
    if (
      initialValues.exchangeRate &&
      initialValues.conversionDate &&
      initialValues.currency === selectedCurrency() &&
      Number(totalCost()) === initialValues.totalCost
    )
      return {
        rate: initialValues.exchangeRate,
        date: initialValues.conversionDate,
      };
    return currencies().find((c) => c.currency === selectedCurrency());
  });

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (currenciesPending()) {
      alert("Currencies are still loading. Please try again shortly.");
      return;
    }
    const form = event.currentTarget as HTMLFormElement;
    const formData = Object.fromEntries(new FormData(form).entries());
    const name = formData["expense-name"];
    const costRaw = formData["expense-totalcost"];
    const category = formData["expense-category"];
    const currency = formData["expense-currency"];
    // Resolve the selection to a known participant instead of casting a DOM
    // string to an ID (an undefined option value can become "undefined").
    const payer = formData["expense-paidBy"];
    const paidBy =
      payer === "you"
        ? props.currentUserId
        : payer === "them"
          ? props.otherUserId
          : undefined;
    const splitEqually = formData["expense-splitEqually"];

    if (typeof name !== "string" || name.trim() === "") {
      alert("Name must be a non-empty string");
      return;
    }
    const cost = parseFloat(String(costRaw));
    if (!Number.isFinite(cost) || cost < 0) {
      alert("Total cost must be a valid number");
      return;
    }
    if (typeof category !== "string" || category.trim() === "") {
      alert("Category must be selected");
      return;
    }
    if (!currency || currency !== selectedCurrency() || !exchangeRate()) {
      alert("Currency must be selected");
      return;
    }
    if (
      typeof paidBy !== "string" ||
      paidBy.trim() === "" ||
      paidBy === "undefined" ||
      paidBy === "null"
    ) {
      alert(
        "The selected payer is unavailable. Reopen the expense and try again.",
      );
      return;
    }

    props.onSubmit(event, {
      name: name.trim(),
      totalCost: cost,
      category: category.trim(),
      currency: currency.trim(),
      paidBy,
      splitEqually: splitEqually === "true",
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      class={cn("space-y-4", props.class)}
      id={props.id}
      ref={props.ref}
    >
      <div>
        <Label for={`${props.id}-totalcost`}>Total Cost</Label>
        <NumberInput
          id={`${props.id}-totalcost`}
          name="expense-totalcost"
          allowDecimal={true}
          required
          class="w-full rounded border p-3 text-base sm:p-2 sm:text-sm"
          value={totalCost()}
          onInput={(event) => setTotalCost(event.currentTarget.value)}
        />
        <Show
          when={selectedCurrency() !== "USD" && exchangeRate() && totalCost()}
        >
          <div class="mt-2 text-sm text-muted-foreground">
            ≈{" "}
            {formatDollars(
              parseFloat(totalCost()) / (exchangeRate()?.rate ?? 1),
            )}{" "}
            USD
          </div>
        </Show>
      </div>

      <div>
        <Label
          for={`${props.id}-name`}
          class="mb-2 block text-base font-medium sm:mb-1 sm:text-sm"
        >
          Name
        </Label>
        <Input
          id={`${props.id}-name`}
          name="expense-name"
          type="text"
          required
          value={name()}
          onInput={(event) => {
            const newName = event.currentTarget.value;
            setName(newName);
            if (props.isNewExpense && newName.length >= 3) {
              const currentCategory = category();
              const shouldSuggest =
                !isManualSelection ||
                currentCategory === "None" ||
                !currentCategory;
              if (shouldSuggest) {
                const suggestedCategory = suggestCategory(newName);
                if (suggestedCategory) {
                  setCategory(suggestedCategory);
                }
              }
            }
          }}
        />
      </div>

      <div>
        <Label for={`${props.id}-currency`}>Currency</Label>
        <Show when={supportedCurrencies() != null}>
          <Select
            id={`${props.id}-currency`}
            name="expense-currency"
            required
            value={selectedCurrency()}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (!props.isNewExpense && next !== selectedCurrency())
                setTotalCost("");
              setSelectedCurrency(next);
            }}
          >
            <For each={currencies().map(({ currency }) => currency)}>
              {(currency) => (
                <option
                  value={currency}
                  selected={selectedCurrency() === currency}
                >
                  {currency}
                </option>
              )}
            </For>
          </Select>
        </Show>
        <Show when={selectedCurrency() !== "USD" && exchangeRate()}>
          <div class="mt-2 text-sm text-muted-foreground">
            <div>
              {exchangeRate()?.rate.toFixed(2)} {selectedCurrency()} = 1 USD
            </div>
            <div class="text-xs text-muted-foreground">
              (last updated:{" "}
              {parseExpenseDate(
                exchangeRate()?.date ?? "1970-01-01",
              ).toLocaleDateString()}
              )
            </div>
          </div>
        </Show>
      </div>

      <div>
        <Label for={`${props.id}-category`}>Category</Label>
        <Select
          id={`${props.id}-category`}
          name="expense-category"
          required
          value={category()}
          onChange={(event) => {
            const selectedCategory = event.currentTarget.value;
            setCategory(selectedCategory);
            isManualSelection = !(
              selectedCategory === "None" || !selectedCategory
            );
          }}
        >
          <For each={CATEGORIES}>
            {(category) => <option value={category}>{category}</option>}
          </For>
        </Select>
      </div>

      <div>
        <Label for={`${props.id}-paidBy`}>Who Paid?</Label>
        <Select
          id={`${props.id}-paidBy`}
          name="expense-paidBy"
          required
          value={payer()}
          onChange={(event) => setPayer(event.currentTarget.value)}
        >
          <option value="you">You</option>
          <option value="them">Them</option>
        </Select>
      </div>

      <div>
        <Label for={`${props.id}-splitEqually`}>Split Type</Label>
        <Select
          id={`${props.id}-splitEqually`}
          name="expense-splitEqually"
          required
          value={splitEqually() ? "true" : "false"}
          onChange={(event) =>
            setSplitEqually(event.currentTarget.value === "true")
          }
        >
          <option value="true">Split Equally</option>
          <option value="false">One Person Pays All</option>
        </Select>
      </div>

      <Show when={!props.isNewExpense && selectedCurrency() !== "USD"}>
        <div class="mt-4 rounded-md border border-blue-500/20 bg-blue-500/10 p-3">
          <div class="text-sm text-blue-600">
            The original exchange rate is preserved when the amount and currency
            stay the same. Changing either uses the latest rate.
          </div>
        </div>
      </Show>
    </form>
  );
}
