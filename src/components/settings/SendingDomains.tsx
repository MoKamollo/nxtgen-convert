"use client";
import { useCallback, useEffect, useState } from "react";
import { Copy, Globe, Plus, RefreshCw } from "lucide-react";
import { ConfirmAction, ErrorState, inputClass, LoadingState } from "@/components/modules/ModulePrimitives";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { apiFetch, apiUrl } from "@/lib/org";
import type { DnsRecord } from "@/lib/sending-domains";

type Domain = { id: string; domain: string; status: string; dnsRecords: DnsRecord[]; addresses: string[]; lastCheckedAt: string | null };

export function SendingDomains({ notify }: { notify: (message: string) => void }) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [allowed, setAllowed] = useState(true);
  const [platformSender, setPlatformSender] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [address, setAddress] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await apiFetch(apiUrl("/api/integrations/sending-domains"));
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setDomains(body.data);
      setConfigured(body.configured);
      setAllowed(body.allowed);
      setPlatformSender(body.platformSender);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Sending domains could not be loaded");
      setDomains([]);
    }
  }, []);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  async function call(key: string, path: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(key);
    setError("");
    try {
      const response = await apiFetch(apiUrl(path), { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error);
      await load();
      return true;
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Something went wrong. Please try again.");
      return false;
    } finally {
      setBusy("");
    }
  }

  async function addDomain(event: React.FormEvent) {
    event.preventDefault();
    if (await call("add", "/api/integrations/sending-domains", "POST", { domain: name })) { setName(""); notify("Domain added. Add the DNS records next."); }
  }
  async function addAddress(domain: Domain) {
    const local = (address[domain.id] ?? "").trim().toLowerCase();
    if (!local) return;
    const full = local.includes("@") ? local : `${local}@${domain.domain}`;
    if (await call(domain.id, `/api/integrations/sending-domains/${domain.id}`, "PATCH", { addresses: [...domain.addresses, full] })) setAddress((current) => ({ ...current, [domain.id]: "" }));
  }

  return (
    <div className="space-y-4 rounded-xl border border-surface-800 bg-surface-900/50 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-surface-200"><Globe size={15} className="text-surface-500" />Sending domains</h3>
        <p className="mt-1 text-xs leading-5 text-surface-400">Verify your domain to send from your own address. {platformSender ? `Until then, email goes from ${platformSender} with your name, and replies come to you.` : "Until then, email goes from the default address with your name, and replies come to you."}</p>
      </div>
      {error && <ErrorState message={error} />}
      {!allowed && <p className="rounded-lg border border-brand-500/20 bg-brand-500/10 px-3 py-2 text-xs text-surface-200">Your own sending domain is not in your plan. Open Billing to upgrade.</p>}
      {allowed && !configured && <p className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">Email sending is not set up yet, so domains cannot be added.</p>}
      <form onSubmit={addDomain} className="flex flex-wrap gap-2">
        <input required value={name} onChange={(event) => setName(event.target.value)} aria-label="Domain" placeholder="example.com" className={`${inputClass} min-w-48 flex-1`} />
        <Button type="submit" icon={Plus} variant="primary" loading={busy === "add"} disabled={!configured || !allowed}>Add domain</Button>
      </form>
      {!domains ? <LoadingState /> : domains.map((domain) => {
        const verified = domain.status === "verified";
        return (
          <div key={domain.id} className="space-y-3 rounded-xl border border-surface-800 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><p className="text-sm font-semibold text-surface-100">{domain.domain}</p><Badge variant={verified ? "success" : "warning"} size="sm">{verified ? "Verified" : domain.status.replace(/_/g, " ")}</Badge></div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" icon={RefreshCw} loading={busy === domain.id} onClick={() => void call(domain.id, `/api/integrations/sending-domains/${domain.id}`, "POST")}>Check again</Button>
                <ConfirmAction label="Remove" onConfirm={async () => { await call(domain.id, `/api/integrations/sending-domains/${domain.id}`, "DELETE"); }} />
              </div>
            </div>
            {!verified && (
              <div className="space-y-2">
                <p className="text-xs leading-5 text-surface-400">Add these records where you manage your domain, then check again. It can take a few hours.</p>
                {domain.dnsRecords.map((record) => (
                  <div key={`${record.type}-${record.name}-${record.value}`} className="rounded-lg bg-surface-950 p-3 text-[11px] leading-5 text-surface-300">
                    <p><span className="text-surface-500">Type</span> {record.type}{record.priority !== undefined && <> <span className="text-surface-500">Priority</span> {record.priority}</>}</p>
                    <p className="break-all"><span className="text-surface-500">Name</span> <code>{record.name}</code></p>
                    <p className="break-all"><span className="text-surface-500">Value</span> <code>{record.value}</code></p>
                    <Button size="xs" variant="ghost" icon={Copy} onClick={() => { void navigator.clipboard.writeText(record.value); notify("Value copied"); }}>Copy value</Button>
                  </div>
                ))}
              </div>
            )}
            {verified && (
              <div className="space-y-2">
                <p className="text-xs text-surface-400">Addresses you can send from</p>
                {domain.addresses.map((item) => (
                  <div key={item} className="flex items-center justify-between gap-2 text-xs text-surface-200"><span className="break-all">{item}</span>
                    <ConfirmAction label="Remove" onConfirm={async () => { await call(domain.id, `/api/integrations/sending-domains/${domain.id}`, "PATCH", { addresses: domain.addresses.filter((value) => value !== item) }); }} />
                  </div>
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <input value={address[domain.id] ?? ""} onChange={(event) => setAddress((current) => ({ ...current, [domain.id]: event.target.value }))} aria-label={`New address at ${domain.domain}`} placeholder={`hello@${domain.domain}`} className={`${inputClass} min-w-48 flex-1`} />
                  <Button size="sm" variant="outline" icon={Plus} onClick={() => void addAddress(domain)}>Add address</Button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
