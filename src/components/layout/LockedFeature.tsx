import Link from "next/link";
import { Lock } from "lucide-react";
import type { SessionUser } from "@/hooks/useSession";
import { FEATURE_LABELS, pageFeature } from "@/lib/plan-rules";

export function LockedFeature({ pathname, session }: { pathname: string; session: SessionUser | null }) {
  const feature = pageFeature(pathname) ?? "segmentation";
  const upgradePlan = session?.org?.lockedFeatures?.[feature];
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-500/10 text-brand-400"><Lock size={20} /></div>
      <h1 className="text-lg font-bold text-surface-50">{FEATURE_LABELS[feature] ?? "This feature"}</h1>
      <p className="max-w-md text-sm text-surface-400">
        {upgradePlan ? `This is included from the ${upgradePlan} plan. Your data is kept, and it opens again when you upgrade.` : "This is not included in your plan."}
      </p>
      <Link href="/settings?section=billing" className="gradient-brand inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium text-white">See plans</Link>
    </div>
  );
}
