"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/hooks/useSession";
import { pageUnlocked } from "@/lib/plan-rules";
import { LockedFeature } from "./LockedFeature";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

const MENU_ID = "app-menu";

export function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { session } = useSession();
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const features = session?.org?.features;
  const locked = features ? !pageUnlocked(pathname, features) : false;

  useEffect(() => {
    if (!menuOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const desktop = window.matchMedia("(min-width: 1024px)");
    const close = () => setMenuOpen(false);
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKeyDown);
    desktop.addEventListener("change", close);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", close);
      // The page is inert until this render lands, so focus goes back a frame later.
      requestAnimationFrame(() => opener?.focus());
    };
  }, [menuOpen]);

  return (
    <div className="app-shell flex h-dvh overflow-hidden bg-surface-950">
      {menuOpen && <div aria-hidden className="fixed inset-0 z-40 bg-black/60 lg:hidden" onClick={() => setMenuOpen(false)} />}
      <Sidebar id={MENU_ID} panelRef={panel} collapsed={collapsed && !menuOpen} open={menuOpen} onClose={() => setMenuOpen(false)} />
      <div inert={menuOpen} className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((c) => !c)}
          menuId={MENU_ID}
          menuOpen={menuOpen}
          onOpenMenu={() => setMenuOpen(true)}
        />
        <main className="app-content relative flex-1 overflow-y-auto overflow-x-hidden bg-surface-950">
          <div aria-hidden className="pointer-events-none fixed inset-0 z-0" style={{ backgroundImage: "url('/convert-bg.png')", backgroundSize: "cover", backgroundPosition: "center right", opacity: 0.18 }} />
          <div className="relative z-10">
            {locked ? <LockedFeature pathname={pathname} session={session} /> : children}
          </div>
        </main>
      </div>
    </div>
  );
}
