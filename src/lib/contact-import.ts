import { normalizeIdentity } from "./identity-values.ts";

export const IMPORT_STATUSES = ["lead", "prospect", "customer", "vip", "churned"] as const;
export type ImportStatus = typeof IMPORT_STATUSES[number];

export type ImportRow = {
  firstName: string;
  lastName?: string;
  email: string;
  phone?: string;
  status?: ImportStatus;
  jobTitle?: string;
  company?: string;
  source?: string;
  tags: string[];
  customFields: Record<string, string>;
  consent: "granted" | "denied" | null;
};
export type SkippedRow = { row: number; reason: string };
export type ParsedImport = { rows: ImportRow[]; skipped: SkippedRow[]; total: number; consentBasis: "column" | "confirmation"; customFieldNames: string[] };

export class ImportError extends Error {}

type KnownField = "firstName" | "lastName" | "email" | "phone" | "status" | "jobTitle" | "company" | "source" | "tags" | "consent";
const HEADERS: Record<string, KnownField> = {
  firstname: "firstName", first: "firstName", name: "firstName",
  lastname: "lastName", last: "lastName", surname: "lastName",
  email: "email", emailaddress: "email",
  phone: "phone", mobile: "phone", telephone: "phone",
  status: "status",
  jobtitle: "jobTitle", title: "jobTitle", position: "jobTitle",
  company: "company", organization: "company", organisation: "company",
  source: "source", leadsource: "source",
  tags: "tags", tag: "tags", labels: "tags",
  consent: "consent", emailconsent: "consent", marketingconsent: "consent", optin: "consent", optedin: "consent", emailoptin: "consent", subscribed: "consent",
};
const YES = new Set(["yes", "y", "true", "1", "granted", "opted in", "opt in", "subscribed"]);
const NO = new Set(["no", "n", "false", "0", "denied", "revoked", "opted out", "opt out", "unsubscribed"]);
const MAX_CUSTOM_FIELDS = 50;

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cell = "";
  let quoted = false;
  let row: string[] = [];
  const endRow = () => {
    row.push(cell.trim());
    cell = "";
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      endRow();
    } else {
      cell += character;
    }
  }
  if (cell || row.length) endRow();
  return rows;
}

function readConsent(value: string): "granted" | "denied" | null {
  const answer = value.trim().toLowerCase();
  if (YES.has(answer)) return "granted";
  return NO.has(answer) ? "denied" : null;
}

export function parseContactImport(text: string, options: { consentConfirmed: boolean; existingEmails: Set<string> }): ParsedImport {
  const table = parseCsv(text);
  if (table.length < 2) throw new ImportError("The CSV needs a header row and at least one contact");
  const headers = table[0];
  const fields = headers.map((header) => HEADERS[header.trim().toLowerCase().replace(/[\s_-]+/g, "")] ?? null);
  if (!fields.includes("email")) throw new ImportError("The CSV needs an Email column");
  const hasConsentColumn = fields.includes("consent");
  if (!hasConsentColumn && !options.consentConfirmed) {
    throw new ImportError("Add a Consent column, or confirm that everyone on this list agreed to receive your emails");
  }
  const customNames = headers.flatMap((header, index) => fields[index] === null && header.trim() ? [header.trim().slice(0, 60)] : []);
  if (customNames.length > MAX_CUSTOM_FIELDS) throw new ImportError(`A file can have up to ${MAX_CUSTOM_FIELDS} custom columns`);

  const rows: ImportRow[] = [];
  const skipped: SkippedRow[] = [];
  const seen = new Set<string>();
  for (let index = 1; index < table.length; index += 1) {
    const line = index + 1;
    const known: Partial<Record<KnownField, string>> = {};
    const customFields: Record<string, string> = {};
    table[index].forEach((value, column) => {
      if (!value || column >= headers.length) return;
      const field = fields[column];
      if (field) known[field] ??= value;
      else if (headers[column].trim()) customFields[headers[column].trim().slice(0, 60)] = value.slice(0, 1_000);
    });

    if (!known.email) { skipped.push({ row: line, reason: "No email" }); continue; }
    let email: string;
    try { email = normalizeIdentity("email", known.email); } catch { skipped.push({ row: line, reason: "Invalid email" }); continue; }
    if (seen.has(email)) { skipped.push({ row: line, reason: "Repeated in this file" }); continue; }
    if (options.existingEmails.has(email)) { skipped.push({ row: line, reason: "Already in your contacts" }); continue; }
    let phone: string | undefined;
    if (known.phone) {
      try { phone = normalizeIdentity("phone", known.phone); } catch { skipped.push({ row: line, reason: "Invalid phone" }); continue; }
    }
    const status = known.status?.toLowerCase();
    if (status && !IMPORT_STATUSES.includes(status as ImportStatus)) { skipped.push({ row: line, reason: `Unknown status "${known.status!.slice(0, 40)}"` }); continue; }

    seen.add(email);
    const stated = known.consent ? readConsent(known.consent) : null;
    rows.push({
      firstName: (known.firstName ?? email.split("@")[0]).slice(0, 100),
      ...(known.lastName ? { lastName: known.lastName.slice(0, 100) } : {}),
      email,
      ...(phone ? { phone } : {}),
      ...(status ? { status: status as ImportStatus } : {}),
      ...(known.jobTitle ? { jobTitle: known.jobTitle.slice(0, 200) } : {}),
      ...(known.company ? { company: known.company.slice(0, 200) } : {}),
      ...(known.source ? { source: known.source.slice(0, 100) } : {}),
      tags: [...new Set((known.tags ?? "").split(/[;|,]/).map((tag) => tag.trim().slice(0, 60)).filter(Boolean))].slice(0, 50),
      customFields,
      // A stated answer in the file always outranks the tick for the whole list.
      consent: stated ?? (options.consentConfirmed ? "granted" : null),
    });
  }
  return { rows, skipped, total: table.length - 1, consentBasis: hasConsentColumn ? "column" : "confirmation", customFieldNames: [...new Set(customNames)] };
}
