"use client";
import { useEffect, useRef } from "react";
import { Check, ChevronRight, Sparkle, X } from "lucide-react";
import type { BillingPeriod, PublicPlan } from "@/lib/plan-rules";

/**
 * The plan picked on the pricing page: a small tab on the form card, with the details in a drawer beside it
 * (from the bottom on tablets and phones). The same drawer every NxtGen app shows at sign-up.
 * Has to be a direct child of the card.
 */
export function PlanDrawer({ plan, period, refundUrl, refundDays, changeUrl }: { plan: PublicPlan; period: BillingPeriod; refundUrl: string; refundDays: number | null; changeUrl: string }) {
  const drawer = useRef<HTMLDetailsElement>(null);

  function close() {
    if (!drawer.current?.open) return;
    drawer.current.open = false;
    drawer.current.querySelector("summary")?.focus();
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const yearly = period === "yearly";
  const price = yearly ? plan.yearlyPrice : plan.monthlyPrice;
  if (price === null) return null;
  const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: plan.currency, maximumFractionDigits: 0 }).format(value);
  const amount = price === 0 ? money(0) : `${money(price)} a ${yearly ? "year" : "month"}`;
  const detail = price === 0 ? "no payment needed" : !yearly ? "billed monthly" : plan.yearlyPricePerMonth !== null ? `${money(plan.yearlyPricePerMonth)} a month` : "";
  const ai = plan.aiRequestLimit;
  const lines = plan.highlights.filter((line) => !/ AI requests? /.test(line)).slice(0, ai === undefined || ai === 0 ? 6 : 5);
  return (
    <details className="auth-drawer" ref={drawer}>
      <summary><span><b>{plan.name}</b> · {amount}</span><ChevronRight size={15} aria-hidden /></summary>
      <div className="auth-drawer-clip">
        <section className="auth-drawer-panel" aria-label="Your plan">
          <div className="auth-drawer-head">
            <div>
              <h2>{plan.name}</h2>
              <p>{amount}{detail && `, ${detail}`}{yearly && price > 0 && plan.yearlySavingPercent ? <> <em>Save {plan.yearlySavingPercent}%</em></> : null}</p>
            </div>
            <button type="button" className="auth-drawer-close" aria-label="Close" onClick={close}><X size={15} aria-hidden /></button>
          </div>
          <ul>
            {lines.map((line) => <li key={line}><Check size={15} aria-hidden /><span>{line}</span></li>)}
            {ai !== undefined && ai !== 0 && <li><Sparkle size={15} aria-hidden /><span>{ai === null ? "Unlimited AI uses" : `${ai.toLocaleString("en-US")} AI uses a month`}</span></li>}
          </ul>
          {(changeUrl || (price > 0 && refundUrl)) && (
            <div className="auth-drawer-foot">
              {price > 0 && refundUrl ? <a href={refundUrl} target="_blank" rel="noopener noreferrer">{refundDays ? `${refundDays} day refund window` : "Refund policy"}</a> : <span />}
              {changeUrl && <a href={changeUrl} className="auth-drawer-change">Change plan</a>}
            </div>
          )}
        </section>
      </div>
    </details>
  );
}
