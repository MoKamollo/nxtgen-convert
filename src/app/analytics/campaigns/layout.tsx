import type { Metadata } from "next";

export const metadata: Metadata = { title: "Campaign analytics" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
