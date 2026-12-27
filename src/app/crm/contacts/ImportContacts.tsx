"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { AlertCircle, CheckCircle2, FileText, Upload } from "lucide-react";
import { Modal } from "@/components/modules/ModulePrimitives";
import { Button } from "@/components/ui/Button";
import { apiFetch, apiUrl } from "@/lib/org";
import { cn } from "@/lib/utils";

type Result = { inserted: number; skipped: number; skippedRows: Array<{ row: number; reason: string }>; consented: number; customFields: string[] };
type Failure = { message: string; upgrade: boolean; skippedRows: Result["skippedRows"] };

function SkippedRows({ rows, total }: { rows: Result["skippedRows"]; total: number }) {
  if (rows.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-semibold text-surface-300">{total.toLocaleString("en-US")} {total === 1 ? "row" : "rows"} skipped</p>
      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-[11px] text-surface-400">
        {rows.map((row) => <li key={`${row.row}-${row.reason}`}>Row {row.row}: {row.reason}</li>)}
      </ul>
    </div>
  );
}

export function ImportContacts({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  function choose(next: File | undefined) {
    setFailure(null);
    if (!next) return;
    if (!next.name.toLowerCase().endsWith(".csv")) { setFailure({ message: "Choose a .csv file", upgrade: false, skippedRows: [] }); return; }
    setFile(next);
  }

  async function run() {
    if (!file) return;
    setImporting(true);
    setFailure(null);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("consentConfirmed", String(consent));
      const response = await apiFetch(apiUrl("/api/contacts/import"), { method: "POST", body });
      const json = await response.json();
      if (!response.ok) { setFailure({ message: json.error ?? "Import failed", upgrade: response.status === 402, skippedRows: json.skippedRows ?? [] }); return; }
      setResult(json);
      onImported();
    } catch {
      setFailure({ message: "Connection error. Please try again.", upgrade: false, skippedRows: [] });
    } finally {
      setImporting(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Import contacts" width="max-w-md">
      <div className="space-y-4 p-5">
        {result ? (
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-emerald-300"><CheckCircle2 size={16} />{result.inserted.toLocaleString("en-US")} contacts imported</p>
            <p className="mt-1 text-xs text-surface-400">{result.consented.toLocaleString("en-US")} can receive your marketing emails.{result.customFields.length > 0 ? ` Custom fields saved: ${result.customFields.join(", ")}.` : ""}</p>
            <SkippedRows rows={result.skippedRows} total={result.skipped} />
          </div>
        ) : (
          <>
            <button type="button" onClick={() => input.current?.click()}
              onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => { event.preventDefault(); setDragOver(false); choose(event.dataTransfer.files[0]); }}
              className={cn("flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed p-8 text-center transition-colors", dragOver ? "border-brand-500 bg-brand-500/5" : "border-surface-700 hover:border-surface-600")}>
              {file ? <FileText size={22} className="text-brand-400" /> : <Upload size={22} className="text-surface-500" />}
              <span className="text-sm font-semibold text-surface-200">{file ? file.name : "Drop your CSV here"}</span>
              <span className="text-xs text-surface-500">{file ? "Choose another file" : "or tap to browse"}</span>
            </button>
            <input ref={input} type="file" accept=".csv,text/csv" aria-label="CSV file" className="hidden" onChange={(event) => { choose(event.target.files?.[0]); event.target.value = ""; }} />
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-surface-700 bg-surface-800/40 p-3">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-brand-500" />
              <span className="text-xs leading-5 text-surface-300">I confirm that everyone on this list agreed to receive my emails.<span className="block text-surface-500">Not needed when the file has a Consent column with yes or no.</span></span>
            </label>
            {failure && (
              <div role="alert" className="rounded-xl border border-red-500/20 bg-red-500/5 p-3 text-xs leading-5 text-red-300">
                <p className="flex items-start gap-2"><AlertCircle size={14} className="mt-0.5 shrink-0" /><span>{failure.message} {failure.upgrade && <Link href="/settings?section=billing" className="font-semibold underline">See plans</Link>}</span></p>
                <SkippedRows rows={failure.skippedRows} total={failure.skippedRows.length} />
              </div>
            )}
            <div className="rounded-lg bg-surface-800/60 p-3 text-[11px] leading-5 text-surface-400">
              <p><span className="font-semibold text-surface-300">Email</span> is required. Rows without one are skipped and listed.</p>
              <p>Also read: First Name, Last Name, Phone, Status, Job Title, Company, Source, Tags, Consent. Put several tags in one cell with ; between them.</p>
              <p>Any other column is saved as a custom field.</p>
            </div>
          </>
        )}
        <div className="flex justify-end gap-2">
          {result ? <Button variant="gradient" onClick={onClose}>Done</Button> : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button variant="gradient" loading={importing} disabled={!file} onClick={() => void run()}>Import</Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
