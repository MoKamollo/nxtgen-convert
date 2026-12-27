import type { Metadata } from "next";
import { AppLayout } from "@/components/layout/AppLayout";
import { Checkout } from "./Checkout";

export const metadata: Metadata = { title: "Checkout" };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export default async function CheckoutPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  return (
    <AppLayout>
      <Checkout planKey={first(query.plan)} period={first(query.billing_period) || "monthly"} processing={first(query.status) === "processing"} />
    </AppLayout>
  );
}
