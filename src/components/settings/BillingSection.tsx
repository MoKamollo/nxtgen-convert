"use client";
import { useCallback, useEffect, useState } from "react";
import { Check, CreditCard } from "lucide-react";
import { ErrorState, LoadingState, Modal } from "@/components/modules/ModulePrimitives";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { reloadSession, useSession } from "@/hooks/useSession";
import { apiFetch, apiUrl } from "@/lib/org";
import type { BillingPeriod, PublicPlan } from "@/lib/plan-rules";
import { cn } from "@/lib/utils";

type BillingPlan = PublicPlan & { current: boolean };
type Billing = {
  plan: { key: string | null; name: string; contactSales: boolean };
  usage: Array<{ metric: string; label: string; used: number; limit: number | null }>;
  plans: BillingPlan[];
  pendingChoice: { key: string; name: string; billingPeriod: BillingPeriod } | null;
  trial: { endsAt: string; daysLeft: number; basePlanName: string } | null;
  /** Set when this person can start a free trial now. */
  trialOffer: { days: number; plans: Array<{ key: string; name: string }> } | null;
  /** This workspace can pay online now. */
  checkoutOpen: boolean;
  paidOnline: boolean;
  contactUrl: string | null;
  supportEmail: string | null;
  refund: { days: number | null; url: string } | null;
};

const open = (url: string) => window.open(url, "_blank", "noopener,noreferrer");
const number = (value: number) => value.toLocaleString("en-US");
const money = (value: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value);

function Usage({ row, contactSales }: { row: Billing["usage"][number]; contactSales: boolean }) {
  const share = row.limit ? Math.min(100, (row.used / row.limit) * 100) : 0;
  const full = row.limit !== null && row.used >= row.limit;
  return (
    <div className="rounded-lg bg-surface-900/60 p-3">
      <p className="text-xs text-surface-400">{row.label}</p>
      <p className="mt-0.5 text-sm font-bold text-surface-100">{number(row.used)}{row.limit !== null && <span className="font-normal text-surface-400"> of {number(row.limit)}</span>}</p>
      {row.limit !== null
        ? <div className="mt-2 h-1.5 rounded-full bg-surface-800"><div className={cn("h-full rounded-full", full ? "bg-red-500" : share >= 80 ? "bg-amber-500" : "bg-brand-500")} style={{ width: `${share}%` }} /></div>
        : <p className="text-[11px] text-surface-500">{contactSales ? "Set by your contract" : "Unlimited"}</p>}
    </div>
  );
}

/** A full page load, because only the checkout page may load the payment form. */
const goToCheckout = (plan: string, period: BillingPeriod) => window.location.assign(`/checkout?${new URLSearchParams({ plan, billing_period: period })}`);

function PlanCard({ plan, period, contactUrl, checkoutOpen, upgrade }: { plan: BillingPlan; period: BillingPeriod; contactUrl: string | null; checkoutOpen: boolean; upgrade: boolean }) {
  const price = period === "yearly" ? plan.yearlyPrice : plan.monthlyPrice;
  const free = plan.monthlyPrice === 0;
  const buyOnline = checkoutOpen && !plan.contactSales && !plan.priceUnavailable;
  return (
    <div className={cn("flex flex-col rounded-xl border p-4", plan.current ? "border-brand-500 bg-brand-500/5" : "border-surface-800 bg-surface-950")}>
      <div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold text-surface-100">{plan.name}</p>{plan.current && <Badge variant="purple" size="sm">Current</Badge>}</div>
      {plan.priceUnavailable
        ? <p className="mt-2 text-sm text-surface-300">Price not available right now</p>
        : plan.contactSales || price === null
        ? <><p className="mt-2 text-xl font-bold text-surface-50">Contact Sales</p><p className="mt-1 text-xs text-surface-400">Custom limits</p></>
        : <>
            <p className="mt-2 text-xl font-bold text-surface-50">{money(price, plan.currency)}<span className="text-xs font-normal text-surface-400"> a {period === "yearly" && !free ? "year" : "month"}</span></p>
            <p className="mt-1 text-xs text-surface-400">{free ? "Free, no card needed" : period === "yearly" ? plan.yearlyPricePerMonth !== null ? `${money(plan.yearlyPricePerMonth, plan.currency)} a month, billed yearly` : "Billed yearly" : "Billed monthly"}</p>
            <ul className="mt-3 space-y-1.5">{plan.highlights.map((line) => <li key={line} className="flex gap-1.5 text-xs leading-4 text-surface-300"><Check size={12} className="mt-0.5 shrink-0 text-brand-400" />{line}</li>)}</ul>
          </>}
      <div className="mt-auto pt-4">
        {plan.current
          ? <p className="flex h-9 items-center justify-center gap-1.5 text-xs text-surface-400"><Check size={13} />Your plan</p>
          : free ? <p className="flex min-h-9 items-center justify-center text-center text-xs text-surface-400">To move to {plan.name}, contact us</p>
          : <Button fullWidth variant={plan.contactSales ? "outline" : "primary"} disabled={!buyOnline && !contactUrl} onClick={() => buyOnline ? goToCheckout(plan.key, period) : contactUrl && open(contactUrl)}>{plan.contactSales ? "Contact Sales" : buyOnline ? "Select plan" : upgrade ? "Contact us to upgrade" : "Contact us to change"}</Button>}
      </div>
    </div>
  );
}

export function BillingSection() {
  const { session } = useSession();
  const [billing, setBilling] = useState<Billing | null>(null);
  const [error, setError] = useState("");
  const [showPlans, setShowPlans] = useState(false);
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const [startingTrial, setStartingTrial] = useState("");
  const [trialError, setTrialError] = useState("");
  const sessionPlan = session?.org?.plan;
  const canPay = session?.role === "owner" || session?.role === "admin";

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await apiFetch(apiUrl("/api/billing"));
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setBilling(body.data);
      if (body.data.pendingChoice) setPeriod(body.data.pendingChoice.billingPeriod);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Billing could not be loaded");
    }
  }, []);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  // Billing asks for the newest plan, so the menu follows when it changed.
  useEffect(() => { if (billing && sessionPlan !== undefined && billing.plan.key !== sessionPlan) void reloadSession(); }, [billing, sessionPlan]);

  const startTrial = async (plan: string) => {
    setStartingTrial(plan);
    setTrialError("");
    try {
      const response = await apiFetch(apiUrl("/api/billing/trial"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      await load();
    } catch (cause) {
      setTrialError(cause instanceof Error && cause.message ? cause.message : "The trial could not be started. Please try again.");
    } finally {
      setStartingTrial("");
    }
  };

  return (
    <div className="space-y-5">
      <div><h2 className="text-lg font-bold text-surface-50">Billing and plans</h2><p className="mt-0.5 text-sm text-surface-400">Your plan and what you have used</p></div>
      {error ? <ErrorState message={error} retry={load} /> : !billing ? <LoadingState /> : <>
        {billing.pendingChoice && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-500/30 bg-brand-500/10 p-4">
            <p className="text-xs leading-5 text-surface-200">You chose the {billing.pendingChoice.name} plan when you signed up. {billing.checkoutOpen ? "Finish the payment to switch it on." : "Contact us to switch it on."}</p>
            <Button size="sm" variant="primary" onClick={() => setShowPlans(true)}>Continue</Button>
          </div>
        )}
        {billing.trialOffer && (
          <div className="rounded-xl border border-surface-800 bg-surface-900/50 p-5">
            <h3 className="text-sm font-semibold text-surface-200">Try a plan free for {billing.trialOffer.days} days</h3>
            <p className="mt-2 text-xs leading-5 text-surface-400">No card needed. Each account can start one trial. Email limits stay as they are on your current plan. When the trial ends there is no charge and your data is kept.</p>
            <div className="mt-4 flex flex-wrap gap-2">{billing.trialOffer.plans.map((plan) => <Button key={plan.key} size="sm" variant="primary" disabled={startingTrial !== ""} onClick={() => void startTrial(plan.key)}>{startingTrial === plan.key ? "Starting" : `Try ${plan.name}`}</Button>)}</div>
            {trialError && <p role="alert" className="mt-3 text-xs text-red-400">{trialError}</p>}
          </div>
        )}
        <div className="rounded-xl border border-surface-800 bg-surface-900/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="text-xs text-surface-400">Current plan</p><p className="text-base font-bold text-surface-50">{billing.plan.name}</p>{billing.trial && <p className="mt-0.5 text-xs text-surface-400">{billing.trial.daysLeft === 1 ? "1 day" : `${billing.trial.daysLeft} days`} left. Then the workspace goes back to {billing.trial.basePlanName}, with no charge.</p>}</div>
            <Button variant="outline" onClick={() => setShowPlans(true)}>Change plan</Button>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">{billing.usage.map((row) => <Usage key={row.metric} row={row} contactSales={billing.plan.contactSales} />)}</div>
        </div>
        <div className="rounded-xl border border-surface-800 bg-surface-900/50 p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-surface-200"><CreditCard size={15} className="text-surface-500" />Payment and invoices</h3>
          <p className="mt-2 text-xs leading-5 text-surface-400">
            {billing.paidOnline ? "Your receipt email from Paddle has the links to update your card, see invoices or cancel. A cancelled plan stays on until the end of the paid period, then moves to Free. Your data is kept." : <>For questions about payments, {billing.supportEmail ? <>email <a className="text-brand-400 hover:text-brand-300" href={`mailto:${billing.supportEmail}`}>{billing.supportEmail}</a>.</> : "contact support."}</>}
          </p>
        </div>
        <Modal open={showPlans} onClose={() => setShowPlans(false)} title="Change plan" width="max-w-6xl">
          <div className="space-y-4 p-5">
            <div role="group" aria-label="Billing period" className="inline-flex rounded-lg border border-surface-700 p-1">
              {(["monthly", "yearly"] as const).map((value) => {
                const saving = Math.max(0, ...billing.plans.map((plan) => plan.yearlySavingPercent ?? 0));
                return <button key={value} aria-pressed={period === value} onClick={() => setPeriod(value)} className={cn("rounded-md px-3 py-1.5 text-xs font-medium", period === value ? "bg-brand-500 text-white" : "text-surface-400")}>{value === "monthly" ? "Monthly" : saving ? `Yearly, save ${saving}%` : "Yearly"}</button>;
              })}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">{billing.plans.map((plan, index) => <PlanCard key={plan.key} plan={plan} period={period} contactUrl={billing.contactUrl} checkoutOpen={billing.checkoutOpen && canPay} upgrade={index > billing.plans.findIndex((row) => row.current)} />)}</div>
            {billing.refund && <p className="text-xs text-surface-400">{billing.refund.days ? `${billing.refund.days} day refund window. ` : ""}<a className="text-brand-400 hover:text-brand-300" href={billing.refund.url} target="_blank" rel="noopener noreferrer">Refund and Cancellation Policy</a></p>}
          </div>
        </Modal>
      </>}
    </div>
  );
}
