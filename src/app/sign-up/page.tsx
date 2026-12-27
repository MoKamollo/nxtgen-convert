import { AuthShell, LegalLine } from "@/components/auth/AuthShell";
import { getPublicConfig } from "@/lib/app-config";
import { getPlanCatalog } from "@/lib/plan-catalog";
import { toPublicPlan } from "@/lib/plan-rules";
import { readPlanChoice } from "@/lib/terms-acceptance";
import { SignUpForm } from "./SignUpForm";

export const dynamic = "force-dynamic";

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export default async function SignUpPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [query, config, { plans }] = await Promise.all([searchParams, getPublicConfig(), getPlanCatalog()]);
  const choice = await readPlanChoice(first(query.plan), first(query.billing_period));
  const row = plans.find((plan) => plan.key === choice.planKey);
  const plan = row ? toPublicPlan(row) : null;
  const price = plan ? choice.billingPeriod === "yearly" ? plan.yearlyPrice : plan.monthlyPrice : null;

  return (
    <AuthShell config={config} label="Create account">
      <SignUpForm
        initialEmail={first(query.email).slice(0, 320)}
        next={first(query.next) || null}
        choice={choice}
        intro={
          <>
            <h1>Start your workspace</h1>
            <p className="auth-sub">Create your {config.brandName || "workspace"} account to get started.</p>
            {plan && price !== null && (
              <div className="auth-plan">
                <span>{plan.name} plan</span>
                <strong>{new Intl.NumberFormat("en-US", { style: "currency", currency: plan.currency, minimumFractionDigits: Number.isInteger(price) ? 0 : 2 }).format(price)} a {choice.billingPeriod === "yearly" ? "year" : "month"}</strong>
              </div>
            )}
          </>
        }
        legal={<LegalLine config={config} lead="By creating an account" />}
      />
    </AuthShell>
  );
}
