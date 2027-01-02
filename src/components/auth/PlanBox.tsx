import { Check, Sparkle } from "lucide-react";
import type { BillingPeriod, PublicPlan } from "@/lib/plan-rules";

/** The plan picked on the pricing page, in the same box every NxtGen app shows at sign-up. */
export function PlanBox({ plan, period, refundUrl, refundDays, changeUrl }: { plan: PublicPlan; period: BillingPeriod; refundUrl: string; refundDays: number | null; changeUrl: string }) {
  const yearly = period === "yearly";
  const price = yearly ? plan.yearlyPrice : plan.monthlyPrice;
  if (price === null) return null;
  const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: plan.currency, maximumFractionDigits: 0 }).format(value);
  const ai = plan.aiRequestLimit;
  const lines = plan.highlights.filter((line) => !/ AI requests? /.test(line)).slice(0, ai === undefined || ai === 0 ? 4 : 3);
  return (
    <section className="auth-plan" aria-label="Your plan">
      <div className="auth-plan-top">
        <div><small>Your plan</small><strong>{plan.name}</strong></div>
        <div className="auth-plan-price">
          <strong>{price === 0 ? "Free" : <>{money(price)}<i> a {yearly ? "year" : "month"}</i></>}</strong>
          {price > 0 && (yearly
            ? <p>{plan.yearlyPricePerMonth !== null && `${money(plan.yearlyPricePerMonth)} a month`}{plan.yearlySavingPercent ? <> <em>Save {plan.yearlySavingPercent}%</em></> : null}</p>
            : <p>Billed monthly</p>)}
        </div>
      </div>
      <ul>
        {lines.map((line) => <li key={line}><Check size={14} aria-hidden /><span>{line}</span></li>)}
        {ai !== undefined && ai !== 0 && <li><Sparkle size={14} aria-hidden /><span>{ai === null ? "Unlimited AI uses" : `${ai.toLocaleString("en-US")} AI uses a month`}</span></li>}
      </ul>
      {(changeUrl || (price > 0 && refundUrl)) && (
        <div className="auth-plan-foot">
          {price > 0 && refundUrl ? <a href={refundUrl} target="_blank" rel="noopener noreferrer">{refundDays ? `${refundDays} day refund window` : "Refund policy"}</a> : <span />}
          {changeUrl && <a href={changeUrl}>Change plan</a>}
        </div>
      )}
    </section>
  );
}
