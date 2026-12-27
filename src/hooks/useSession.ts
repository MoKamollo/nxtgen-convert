"use client";
import { useEffect, useState } from "react";
import type { PublicConfig } from "@/lib/app-config";

export interface SessionUser {
  tenantId: string;
  role: string;
  app?: PublicConfig;
  org: { id: string; name: string; plan: string | null; planName: string; features?: string[]; lockedFeatures?: Record<string, string | null> } | null;
  user: { id: string; name: string; email: string; jobTitle: string | null; avatar: string | null; timezone?: string | null } | null;
}

let cached: SessionUser | null = null;
let promise: Promise<SessionUser | null> | null = null;
const listeners = new Set<(session: SessionUser | null) => void>();

async function fetchSession(): Promise<SessionUser | null> {
  try {
    const res = await fetch("/api/users/me");
    if (res.status === 401 && typeof window !== "undefined") {
      window.location.href = "/login";
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    cached = data;
    return data;
  } catch {
    return null;
  }
}

/** Reads the session again, for example after the plan or the name changed. */
export async function reloadSession(): Promise<void> {
  promise = fetchSession();
  const value = await promise;
  if (value) listeners.forEach((listener) => listener(value));
}

export function useSession() {
  const [session, setSession] = useState<SessionUser | null>(cached);
  const [loading, setLoading] = useState(!cached);

  useEffect(() => {
    let active = true;
    listeners.add(setSession);
    if (!cached) {
      if (!promise) promise = fetchSession();
      promise.then((value) => {
        if (!value) promise = null;
        if (!active) return;
        setSession(value);
        setLoading(false);
      });
    }
    return () => { active = false; listeners.delete(setSession); };
  }, []);

  return { session, loading };
}
