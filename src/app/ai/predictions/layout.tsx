import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customer signals" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
