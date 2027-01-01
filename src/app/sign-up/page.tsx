import { AuthShell, LegalLine } from "@/components/auth/AuthShell";
import { getPublicConfig } from "@/lib/app-config";
import { getPricedCatalog } from "@/lib/plan-catalog";
import { toPublicPlan } from "@/lib/plan-rules";
import { readPlanChoice } from "@/lib/terms-acceptance";
import { SignUpForm } from "./SignUpForm";

export const dynamic = "force-dynamic";

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export default async function SignUpPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [query, config, { plans }] = await Promise.all([searchParams, getPublicConfig(), getPricedCatalog()]);
  const choice = await readPlanChoice(first(query.plan), first(query.billing_period));
  const row = plans.find((plan) => plan.key === choice.planKey);
  const plan = row ? toPublicPlan(row, config.brandName || undefined) : null;
  const price = plan ? choice.billingPeriod === "yearly" ? plan.yearlyPrice : plan.monthlyPrice : null;

  return (
    <AuthShell config={config} logoHeight={46}>
      <SignUpForm
        initialEmail={first(query.email).slice(0, 320)}
        next={first(query.next) || null}
        choice={choice}
        plan={
          plan && price !== null && (
            <div className="auth-plan">
              <span>{plan.name} plan</span>
              <strong>{price === 0 ? "Free" : <>{new Intl.NumberFormat("en-US", { style: "currency", currency: plan.currency, minimumFractionDigits: Number.isInteger(price) ? 0 : 2 }).format(price)} a {choice.billingPeriod === "yearly" ? "year" : "month"}</>}</strong>
              <ul>{plan.highlights.map((line) => <li key={line}>{line}</li>)}</ul>
              {price > 0 && config.refundUrl && <p>{Number(config.refundDays) ? `${Number(config.refundDays)} day refund window. ` : ""}<a href={config.refundUrl} target="_blank" rel="noopener noreferrer">Refund and Cancellation Policy</a></p>}
            </div>
          )
        }
        legal={<LegalLine config={config} lead="By creating an account" />}
      />
    </AuthShell>
  );
}
