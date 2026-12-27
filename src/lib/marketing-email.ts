export const POSTAL_ADDRESS_REQUIRED = "Add your postal address in Settings, Organization before sending marketing email. It is required in every marketing email footer.";

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]!));
}

/** RFC 2369 and RFC 8058 one-click unsubscribe. */
export function unsubscribeHeaders(unsubscribeUrl: string, mailbox: string): Record<string, string> {
  const targets = [`<${unsubscribeUrl}>`];
  if (mailbox) targets.unshift(`<mailto:${mailbox}?subject=unsubscribe>`);
  return { "List-Unsubscribe": targets.join(", "), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

export function marketingFooter(input: { senderName: string; postalAddress: string; unsubscribeUrl: string }): string {
  const address = escapeHtml(input.postalAddress).replace(/\r?\n/g, ", ");
  return `<div style="font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:#64748b;text-align:center;margin:32px auto 0;padding:16px;max-width:600px;border-top:1px solid #cbd5e1"><p style="margin:0">${escapeHtml(input.senderName)}, ${address}</p><p style="margin:6px 0 0"><a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#64748b;text-decoration:underline">Unsubscribe</a></p></div>`;
}

/** The small line plans with a badge carry in every email. */
export function sentWithBadge(brandName: string, url: string): string {
  const name = escapeHtml(brandName);
  const link = /^https?:\/\//.test(url) ? `<a href="${escapeHtml(url)}" style="color:#94a3b8;text-decoration:underline">${name}</a>` : name;
  return `<p style="font-family:Arial,sans-serif;font-size:11px;line-height:1.6;color:#94a3b8;text-align:center;margin:8px auto 0;padding:0 16px 16px">Sent with ${link}</p>`;
}

export function appendToBody(html: string, block: string): string {
  const index = html.toLowerCase().lastIndexOf("</body>");
  return index === -1 ? html + block : html.slice(0, index) + block + html.slice(index);
}
