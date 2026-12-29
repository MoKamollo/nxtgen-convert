"use client";
import { useCallback, useEffect, useState } from "react";
import { ErrorState, FilterTabs, LoadingState, Modal, StatusBadge } from "@/components/modules/ModulePrimitives";
import { Button } from "@/components/ui/Button";
import { apiFetch, apiUrl } from "@/lib/org";

type Delivery = { id: string; status: string; error: string | null; updatedAt: string; email: string | null; firstName: string | null; lastName: string | null };
type Log = { data: Delivery[]; summary: Record<string, number>; total: number; hasMore: boolean };

export function DeliveryLog({ campaign, onClose }: { campaign: { id: string; name: string }; onClose: () => void }) {
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLog(null);
    try {
      const response = await apiFetch(apiUrl(`/api/campaigns/${campaign.id}/deliveries`, { page: String(page), filter }));
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setLog(body);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "The delivery log could not be loaded");
    }
  }, [campaign.id, filter, page]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  return (
    <Modal open onClose={onClose} title={`Delivery log: ${campaign.name}`} width="max-w-2xl">
      <div className="space-y-4 p-5">
        {log && Object.keys(log.summary).length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs text-surface-300">
            {Object.entries(log.summary).map(([status, total]) => <span key={status} className="rounded-full border border-surface-700 px-2.5 py-1 capitalize">{status} {total.toLocaleString("en-US")}</span>)}
          </div>
        )}
        <FilterTabs value={filter} onChange={(value) => { setFilter(value); setPage(1); }} options={[{ value: "all", label: "All" }, { value: "problems", label: "Bounces and complaints" }]} />
        {error ? <ErrorState message={error} retry={load} /> : !log ? <LoadingState /> : log.data.length === 0 ? (
          <p className="py-8 text-center text-xs text-surface-500">{filter === "problems" ? "No bounces, complaints or failures" : "Nothing has been sent yet"}</p>
        ) : (
          <ul className="divide-y divide-surface-800 rounded-xl border border-surface-800">
            {log.data.map((row) => (
              <li key={row.id} className="flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-surface-200">{row.email ?? "Deleted contact"}</p>
                  {row.error && <p className="mt-0.5 break-words text-[11px] text-amber-300">{row.error}</p>}
                  <p className="mt-0.5 text-[11px] text-surface-500">{new Date(row.updatedAt).toLocaleString()}</p>
                </div>
                <StatusBadge value={row.status} />
              </li>
            ))}
          </ul>
        )}
        {log && (page > 1 || log.hasMore) && (
          <div className="flex justify-between">
            <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>Previous</Button>
            <Button size="sm" variant="outline" disabled={!log.hasMore} onClick={() => setPage((value) => value + 1)}>Next</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
