import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customer analytics" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
