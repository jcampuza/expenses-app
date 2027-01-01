import { cn, formatDollars } from "@/lib/utils";
import { Id } from "@convex/_generated/dataModel";
import { api } from "@convex/_generated/api";
import { createQuery } from "@/lib/convex";
import { Skeleton } from "@/components/ui/skeleton";

const getBalanceTitle = (totalBalance: number, userName?: string | null) => {
  if (totalBalance > 0) {
    const theirName = userName ?? "They";
    return `${theirName} owes ${formatDollars(Math.abs(totalBalance))}`;
  }
  if (totalBalance < 0) {
    return `You owe ${formatDollars(Math.abs(totalBalance))}`;
  }
  return "All debts settled";
};

export function ConnectionsPageHeaderSkeleton() {
  return (
    <div class="space-y-2">
      <Skeleton class="h-8 w-60" />
      <Skeleton class="h-8 w-80" />
    </div>
  );
}

export function ConnectionsPageHeader(props: {
  connectionId: Id<"user_connections">;
}) {
  const summaryQuery = createQuery(api.expenses.getSharedSummary, () => ({
    connectionId: props.connectionId,
  }));

  return (
    <div>
      <h1 class="text-2xl font-semibold">{summaryQuery()?.user.name}</h1>
      <p
        class={cn(
          "mb-4",
          (summaryQuery()?.totalBalance ?? 0) > 0 && "text-success",
          (summaryQuery()?.totalBalance ?? 0) < 0 && "text-destructive",
        )}
      >
        {getBalanceTitle(
          summaryQuery()?.totalBalance ?? 0,
          summaryQuery()?.user.name,
        )}
      </p>
    </div>
  );
}
