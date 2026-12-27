"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, Lock } from "lucide-react";
import { ErrorState, LoadingState } from "@/components/modules/ModulePrimitives";
import { Button } from "@/components/ui/Button";
import { reloadSession, useSession } from "@/hooks/useSession";
import { apiFetch, apiUrl } from "@/lib/org";
import type { BillingPeriod } from "@/lib/plan-rules";

type Order = { plan: { key: string; name: string; currency: string; price: number }; period: BillingPeriod; policy: { revision: string; termsUrl: string; refundUrl: string } };
type Session = { priceId: string; customData: Record<string, unknown>; environment: "sandbox" | "live"; clientToken: string };
type PaddleEvent = { name?: string };
type PaddleApi = {
  Environment: { set: (name: string) => void };
  Initialize: (options: { token: string; eventCallback: (event: PaddleEvent) => void }) => void;
  Checkout: { open: (options: Record<string, unknown>) => void };
};
declare global { interface Window { Paddle?: PaddleApi } }

const PADDLE_SCRIPT = "https://cdn.paddle.com/paddle/v2/paddle.js";
const FRAME = "checkout-frame";
const POLL_MS = 4_000;
const SLOW_AFTER_MS = 2 * 60_000;
const button = "inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium";

function loadPaddle(): Promise<PaddleApi> {
  if (window.Paddle) return Promise.resolve(window.Paddle);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PADDLE_SCRIPT;
    script.onload = () => window.Paddle ? resolve(window.Paddle) : reject(new Error("Paddle is missing"));
    script.onerror = () => { script.remove(); reject(new Error("Paddle did not load")); };
    document.head.append(script);
  });
}

function Notice({ message, contactUrl }: { message: string; contactUrl?: string }) {
  return (
    <div className="space-y-4">
      <ErrorState message={message} />
      <div className="flex flex-wrap gap-2">
        {contactUrl && <a className={`${button} bg-brand-500 text-white hover:bg-brand-600`} href={contactUrl} target="_blank" rel="noopener noreferrer">Contact us</a>}
        <Link className={`${button} border border-surface-700 text-surface-300 hover:text-surface-100`} href="/settings?section=billing">Back to billing</Link>
      </div>
    </div>
  );
}

/** Paddle says the payment went through, but only the billing service turns a plan on. */
function Processing({ planKey }: { planKey: string }) {
  const [active, setActive] = useState("");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>, stopped = false;
    const check = async () => {
      try {
        const response = await apiFetch(apiUrl("/api/billing"));
        const plan = response.ok ? (await response.json()).data.plan as { key: string; name: string } : null;
        if (stopped) return;
        if (plan && plan.key === planKey) { setActive(plan.name); void reloadSession(); return; }
      } catch { /* The next check tries again. */ }
      if (stopped) return;
      if (Date.now() - started > SLOW_AFTER_MS) setSlow(true);
      timer = setTimeout(check, POLL_MS);
    };
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [planKey]);

  return active ? (
    <div role="status" className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6">
      <p className="flex items-center gap-2 text-base font-semibold text-surface-50"><CheckCircle2 size={18} className="text-emerald-400" />Your {active} plan is active</p>
      <Link className={`${button} bg-brand-500 text-white hover:bg-brand-600`} href="/dashboard">Go to dashboard</Link>
    </div>
  ) : (
    <div role="status" className="space-y-2 rounded-xl border border-surface-800 bg-surface-900/50 p-6">
      <p className="flex items-center gap-2 text-base font-semibold text-surface-50"><Loader2 size={18} className="animate-spin text-brand-400" />Payment processing</p>
      <p className="text-sm leading-6 text-surface-400">{slow
        ? "This is taking longer than usual. You can leave this page: your plan switches on by itself once the payment is confirmed. Please do not pay again."
        : "Your plan switches on here as soon as the payment is confirmed. This usually takes less than a minute."}</p>
    </div>
  );
}

export function Checkout({ planKey, period, processing }: { planKey: string; period: string; processing: boolean }) {
  const { session } = useSession();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [paying, setPaying] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await apiFetch(apiUrl("/api/billing/checkout", { plan: planKey, billing_period: period }));
      const body = await response.json();
      if (response.status === 403) throw new Error("Only an owner or an admin can change the plan.");
      if (!response.ok) throw new Error(body.error);
      setOrder(body.data);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Checkout is not available right now. Please try again shortly.");
    }
  }, [planKey, period]);
  useEffect(() => { if (!processing) void Promise.resolve().then(load); }, [load, processing]);

  async function pay(event: React.FormEvent) {
    event.preventDefault();
    if (!order) return;
    setStarting(true);
    try {
      const response = await apiFetch(apiUrl("/api/billing/checkout"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: order.plan.key, billingPeriod: order.period, acceptedPolicies: accepted, policyRevision: order.policy.revision }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      const checkout = body.data as Session;
      const paddle = await loadPaddle().catch(() => { throw new Error("The payment form could not load. Turn off any ad blocker for this page and try again."); });
      const done = `${window.location.origin}/checkout?${new URLSearchParams({ status: "processing", plan: order.plan.key })}`;
      setPaying(true);
      if (checkout.environment === "sandbox") paddle.Environment.set("sandbox");
      paddle.Initialize({ token: checkout.clientToken, eventCallback: (paddleEvent) => { if (paddleEvent.name === "checkout.completed") window.location.assign(done); } });
      // The frame target must be on the page before Paddle looks for it.
      requestAnimationFrame(() => paddle.Checkout.open({
        items: [{ priceId: checkout.priceId, quantity: 1 }],
        customData: checkout.customData,
        settings: { displayMode: "inline", frameTarget: FRAME, frameInitialHeight: 490, theme: "dark", successUrl: done, frameStyle: "width:100%;background:transparent;border:none;min-height:490px;" },
      }));
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Checkout is not available right now. Please try again shortly.");
    }
    setStarting(false);
  }

  const price = order && new Intl.NumberFormat("en-US", { style: "currency", currency: order.plan.currency, minimumFractionDigits: Number.isInteger(order.plan.price) ? 0 : 2 }).format(order.plan.price);
  const link = "text-brand-400 underline underline-offset-2 hover:text-brand-300";
  return (
    <div className="mx-auto max-w-xl space-y-5 p-4 sm:p-8">
      <h1 className="text-xl font-bold text-surface-50">Checkout</h1>
      {processing ? <Processing planKey={planKey} />
        : error ? <Notice message={error} contactUrl={session?.app?.contactUrl} />
        : !order ? <LoadingState />
        : <div className="overflow-hidden rounded-xl border border-surface-800 bg-surface-900/50">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-surface-800 p-5">
              <p className="text-base font-semibold text-surface-50">{order.plan.name} plan</p>
              <p className="text-base font-bold text-surface-50">{price}<span className="text-xs font-normal text-surface-400"> a {order.period === "yearly" ? "year" : "month"}</span></p>
            </div>
            {paying ? <div className={`${FRAME} min-h-[490px]`} />
              : <form onSubmit={pay} className="space-y-4 p-5">
                  <label className="flex items-start gap-3 text-sm leading-6 text-surface-300">
                    <input type="checkbox" required checked={accepted} onChange={(event) => setAccepted(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-brand-500" />
                    <span>I accept the <a className={link} href={order.policy.termsUrl} target="_blank" rel="noopener noreferrer">Terms of Use</a> and the <a className={link} href={order.policy.refundUrl} target="_blank" rel="noopener noreferrer">Refund and Cancellation Policy</a>.</span>
                  </label>
                  <Button type="submit" variant="primary" fullWidth loading={starting} disabled={!accepted || starting}>Continue to payment</Button>
                </form>}
            <p className="flex items-center justify-center gap-1.5 border-t border-surface-800 p-3 text-xs text-surface-500"><Lock size={12} />Payments are handled by Paddle</p>
          </div>}
    </div>
  );
}
