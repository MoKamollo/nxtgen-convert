import { AuthShell, LegalLine } from "@/components/auth/AuthShell";
import { PlanDrawer } from "@/components/auth/PlanDrawer";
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

  return (
    <AuthShell config={config} logoHeight={46}>
      <SignUpForm
        initialEmail={first(query.email).slice(0, 320)}
        next={first(query.next) || null}
        choice={choice}
        plan={
          plan && (
            <PlanDrawer
              plan={plan}
              period={choice.billingPeriod === "yearly" ? "yearly" : "monthly"}
              refundUrl={config.refundUrl}
              refundDays={Number(config.refundDays) || null}
              changeUrl={config.marketingUrl && `${config.marketingUrl}#pricing`}
            />
          )
        }
        legal={<LegalLine config={config} lead="By creating an account" />}
      />
    </AuthShell>
  );
}
