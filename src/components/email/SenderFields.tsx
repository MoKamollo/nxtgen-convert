"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Field, inputClass } from "@/components/modules/ModulePrimitives";
import { apiFetch, apiUrl } from "@/lib/org";
import { cn } from "@/lib/utils";

export type SenderOptions = { pausedMessage: string | null; configured: boolean; hasPostalAddress: boolean; workspaceName: string; platformSender: string | null; verifiedDomains: string[]; addresses: string[] };

export function useSenderOptions(): SenderOptions | null {
  const [options, setOptions] = useState<SenderOptions | null>(null);
  useEffect(() => {
    let active = true;
    apiFetch(apiUrl("/api/broadcasts/senders")).then(async (response) => {
      if (active && response.ok) setOptions(await response.json());
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return options;
}

/** Says what still blocks sending, with the place to fix it. */
export function SendingNotice({ options }: { options: SenderOptions | null }) {
  if (!options || (options.configured && options.hasPostalAddress && !options.pausedMessage)) return null;
  return (
    <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-xs leading-5 text-amber-200">
      {!options.configured
        ? "Email sending is not set up yet, so nothing can be sent. Ask your administrator to connect the email service."
        : options.pausedMessage ? options.pausedMessage : <>Add your postal address before you send. The law asks for it at the bottom of every marketing email. <Link href="/settings?section=organization" className="font-semibold underline">Add address</Link></>}
    </div>
  );
}

const OTHER = "__other";

export function SenderFields({ options, fromName, fromEmail, onChange }: { options: SenderOptions | null; fromName: string; fromEmail: string; onChange: (value: { fromName: string; fromEmail: string }) => void }) {
  const addresses = options?.addresses ?? [];
  const [typing, setTyping] = useState(false);
  const showInput = addresses.length === 0 || typing;
  const domain = fromEmail.split("@")[1]?.toLowerCase();
  const verified = Boolean(domain && options?.verifiedDomains.includes(domain));
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-4">
        <Field label="From name">
          <input value={fromName} maxLength={100} placeholder={options?.workspaceName || "Your business"} onChange={(event) => onChange({ fromName: event.target.value, fromEmail })} className={inputClass} />
        </Field>
        <Field label={showInput && !verified ? "Reply-to email" : "From email"}>
          {addresses.length > 0 && (
            <select value={typing ? OTHER : fromEmail} aria-label="From email" className={cn(inputClass, typing && "mb-2")}
              onChange={(event) => {
                const other = event.target.value === OTHER;
                setTyping(other);
                onChange({ fromName, fromEmail: other ? "" : event.target.value });
              }}>
              <option value="">Default sender</option>
              {addresses.map((address) => <option key={address} value={address}>{address}</option>)}
              <option value={OTHER}>Another address</option>
            </select>
          )}
          {showInput && <input type="email" value={fromEmail} aria-label="Email address" placeholder="you@company.com" onChange={(event) => onChange({ fromName, fromEmail: event.target.value })} className={inputClass} />}
        </Field>
      </div>
      {options && !verified && (
        <p className="text-[11px] leading-5 text-surface-500">
          {options.platformSender ? `Sent from ${options.platformSender} with your name.` : "Sent from the default address with your name."}
          {fromEmail ? ` Replies go to ${fromEmail}.` : ""} To send from your own address, <Link href="/settings?section=integrations" className="text-brand-400 hover:text-brand-300">verify your domain</Link>.
        </p>
      )}
    </div>
  );
}
