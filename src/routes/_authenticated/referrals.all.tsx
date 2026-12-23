
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Loader2,
  AlertCircle,
  User,
  Gift,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/hooks/use-auth";

interface ReferredProfile {
  id: string;
  full_name: string | null;
}

interface Referral {
  id: string;
  bonus: number;
  created_at: string;
  referred_user_id: string;
  referrer_id: string;
  first_purchase_paid: boolean;
  referredProfile?: ReferredProfile;
}

const PAGE_SIZE = 20;

export const Route = createFileRoute("/_authenticated/referrals/all")({
  head: () => ({
    meta: [{ title: "All Referrals — VevuPay" }],
  }),
  component: AllReferralsPage,
});

function formatMoney(amount: number) {
  return `₦${Number(amount || 0).toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function AllReferralsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    error,
    refetch,
  } = useInfiniteQuery({
    queryKey: ["referrals", "all", user?.id],
    enabled: !!user,
    initialPageParam: 0,

    queryFn: async ({ pageParam = 0 }) => {
      const from = pageParam * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;

      const { data: referralRows, error: referralError } = await supabase
        .from("referrals")
        .select(
          "id, bonus, created_at, referred_user_id, referrer_id, first_purchase_paid"
        )
        .eq("referrer_id", user!.id)
        .order("created_at", { ascending: false })
        .range(from, to);

      if (referralError) throw referralError;

      const referrals = (referralRows || []) as Referral[];

      // Fetch profile names for this page only.
      // Email addresses are deliberately not selected.
      const referredUserIds = [
        ...new Set(
          referrals
            .map((referral) => referral.referred_user_id)
            .filter(Boolean)
        ),
      ];

      let referredProfiles: ReferredProfile[] = [];

      if (referredUserIds.length > 0) {
        const { data: profiles, error: profilesError } = await supabase
          .from("profiles")
          .select("id, full_name")
          .in("id", referredUserIds);

        if (profilesError) throw profilesError;

        referredProfiles = (profiles || []) as ReferredProfile[];
      }

      const profileMap = new Map(
        referredProfiles.map((profile) => [profile.id, profile])
      );

      return referrals.map((referral) => ({
        ...referral,
        referredProfile: profileMap.get(referral.referred_user_id),
      }));
    },

    getNextPageParam: (lastPage, allPages) => {
      return lastPage.length === PAGE_SIZE
        ? allPages.length
        : undefined;
    },
  });

  const allReferrals = data?.pages.flat() || [];

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">
          Loading all referrals...
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl py-6">
        <button
          onClick={() => navigate({ to: "/referrals" })}
          className="mb-4 flex items-center gap-2 text-sm font-medium text-muted-foreground transition hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Referrals
        </button>

        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-6 text-center">
          <AlertCircle className="mx-auto mb-3 h-10 w-10 text-destructive" />

          <h2 className="text-lg font-semibold text-destructive">
            Failed to load referrals
          </h2>

          <p className="mt-1 text-sm text-muted-foreground">
            Please try again later.
          </p>

          <button
            onClick={() => refetch()}
            className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 py-6">
      {/* Header */}
      <div>
        <button
          onClick={() => navigate({ to: "/referrals" })}
          className="mb-4 flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground transition hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Referrals
        </button>

        <h1 className="text-2xl font-bold">All Referrals</h1>

        <p className="mt-1 text-sm text-muted-foreground">
          Complete history of everyone who signed up using your code.
        </p>

        <p className="mt-3 text-xs font-medium text-muted-foreground">
          {allReferrals.length} referral
          {allReferrals.length === 1 ? "" : "s"} loaded
        </p>
      </div>

      {/* Referral list */}
      {allReferrals.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-gray-100 bg-white p-10 text-center shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div className="grid h-14 w-14 place-items-center rounded-full bg-gray-100 dark:bg-gray-700">
            <User className="h-6 w-6 text-muted-foreground" />
          </div>

          <p className="text-sm font-medium">No referrals yet</p>

          <p className="text-xs text-muted-foreground">
            Share your code to start building your list.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <ul className="space-y-2">
            {allReferrals.map((referral) => {
              const referredName =
                referral.referredProfile?.full_name?.trim() ||
                "VevuPay User";

              const initial = referredName.charAt(0).toUpperCase();
              const isPaid = referral.first_purchase_paid;

              return (
                <li
                  key={referral.id}
                  className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-bold text-white ${
                          isPaid
                            ? "bg-gradient-to-br from-green-500 to-emerald-600"
                            : "bg-gradient-to-br from-blue-500 to-green-500"
                        }`}
                      >
                        {initial}
                      </div>

                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">
                          {referredName}
                        </p>

                        <p className="mt-1 text-xs text-muted-foreground">
                          Joined{" "}
                          {new Date(
                            referral.created_at
                          ).toLocaleDateString("en-NG", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`shrink-0 rounded-full px-2 py-1 text-xs ${
                        isPaid
                          ? "bg-green-500/20 text-green-600 dark:text-green-400"
                          : "bg-yellow-500/20 text-yellow-600 dark:text-yellow-400"
                      }`}
                    >
                      {isPaid ? "✓ Bonus Paid" : "Awaiting Purchase"}
                    </span>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-gray-100 pt-3 dark:border-gray-700">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        {isPaid ? "Reward paid" : "Expected reward"}
                      </p>

                      <p
                        className={`mt-1 text-sm font-bold ${
                          isPaid
                            ? "text-green-600 dark:text-green-400"
                            : "text-yellow-600 dark:text-yellow-400"
                        }`}
                      >
                        {formatMoney(referral.bonus || 50)}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Gift className="h-4 w-4" />
                      {isPaid ? "Qualified" : "Not yet qualified"}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          {/* Load more */}
          {hasNextPage && (
            <div className="flex justify-center pt-4">
              <button
                onClick={() => fetchNextPage()}
                disabled={isFetchingNextPage}
                className="flex items-center gap-2 rounded-full border border-gray-200 bg-white px-6 py-2.5 text-sm font-medium transition hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
              >
                {isFetchingNextPage ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading more...
                  </>
                ) : (
                  "Load More"
                )}
              </button>
            </div>
          )}

          {!hasNextPage && allReferrals.length > 0 && (
            <p className="pb-8 pt-4 text-center text-xs text-muted-foreground">
              You've reached the end of your referral list.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
