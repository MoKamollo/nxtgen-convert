import { escapeHtml } from "./marketing-email.ts";

/**
 * The standard NxtGen email. The original is the shared PHP template on the
 * website host, which this app cannot load, so this is a line by line match.
 * tests/fixtures/standard-email.json holds output of the original, and a test
 * fails when the two differ. Change the original first, then this file.
 */
export type StandardEmail = {
  brand: string; heading: string; message: string; siteLabel: string; siteUrl: string;
  subheading?: string; greeting?: string; detailLabel?: string; detailValue?: string;
  ctaLabel?: string; ctaUrl?: string; notice?: string; footer?: string;
};

export function standardEmailHtml(email: StandardEmail, year = new Date().getUTCFullYear()): string {
  const e = Object.fromEntries(Object.entries(email).map(([key, value]) => [key, escapeHtml(value)])) as StandardEmail;
  return '<!DOCTYPE html><!-- NXTGEN_EMAIL_TEMPLATE --><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>' + e.heading + '</title></head>'
    + '<body style="margin:0;padding:0;background-color:#eef0f5;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Oxygen,Ubuntu,sans-serif;"><table width="100%" cellpadding="0" cellspacing="0" style="background-color:#eef0f5;padding:48px 16px;"><tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">'
    + '<tr><td style="background:linear-gradient(135deg,#0f0e17 0%,#1a1640 50%,#12275c 100%);border-radius:14px 14px 0 0;padding:44px 52px 40px;text-align:center;"><div style="display:inline-block;background:rgba(99,102,241,.18);border:1px solid rgba(129,140,248,.35);border-radius:8px;padding:7px 18px;margin-bottom:22px;"><span style="color:#a5b4fc;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">' + e.brand + '</span></div><h1 style="margin:0;color:#f8fafc;font-size:28px;font-weight:700;line-height:1.3;">' + e.heading + '</h1>'
    + (e.subheading ? '<p style="margin:10px 0 0;color:#94a3b8;font-size:15px;line-height:1.5;">' + e.subheading + '</p>' : '') + '</td></tr>'
    + '<tr><td style="background:#fff;padding:48px 52px;border-left:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">'
    + (e.greeting ? '<p style="margin:0 0 22px;color:#374151;font-size:16px;line-height:1.7;">' + e.greeting + '</p>' : '')
    + '<p style="margin:0 0 28px;color:#374151;font-size:16px;line-height:1.7;">' + e.message.replace(/\r?\n/g, (line) => `<br />${line}`) + '</p>'
    + (e.detailValue ? '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #4f46e5;border-radius:8px;padding:16px 20px;margin-bottom:32px;"><p style="margin:0;color:#475569;font-size:14px;">' + ( e.detailLabel ? '<strong>' + e.detailLabel + ':</strong> ' : '') + e.detailValue + '</p></div>' : '' )
    + (e.ctaLabel && e.ctaUrl ? '<div style="text-align:center;margin-bottom:32px;"><a href="' + e.ctaUrl + '" style="display:inline-block;background:linear-gradient(135deg,#4f46e5 0%,#7c3aed 100%);color:#fff;text-decoration:none;font-size:16px;font-weight:700;padding:17px 44px;border-radius:10px;box-shadow:0 4px 14px rgba(79,70,229,.4);">' + e.ctaLabel + ' &rarr;</a></div><p style="margin:0 0 6px;color:#9ca3af;font-size:12px;">If the button does not work, paste this link into your browser:</p><p style="margin:0 0 28px;word-break:break-all;"><a href="' + e.ctaUrl + '" style="color:#4f46e5;font-size:12px;text-decoration:none;">' + e.ctaUrl + '</a></p>' : '')
    + (e.notice ? '<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px 20px;text-align:center;"><p style="margin:0;color:#92400e;font-size:13px;line-height:1.5;">' + e.notice + '</p></div>' : '')
    + '</td></tr><tr><td style="background:#f1f5f9;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 14px 14px;padding:24px 52px;text-align:center;">'
    + (e.footer ? '<p style="margin:0 0 8px;color:#94a3b8;font-size:12px;line-height:1.6;">' + e.footer + '</p>' : '')
    + '<p style="margin:0;color:#cbd5e1;font-size:12px;">&copy; ' + year + ' ' + e.brand + ' &nbsp;&bull;&nbsp; <a href="' + e.siteUrl + '" style="color:#6366f1;text-decoration:none;">' + e.siteLabel + '</a></p></td></tr></table></td></tr></table></body></html>';
}

/** The email that asks a person to join a workspace. */
export function invitationEmail({ brand, workspace, role, acceptUrl, appUrl }: { brand: string; workspace: string; role: string; acceptUrl: string; appUrl: string }): { subject: string; html: string } {
  return {
    subject: `Invitation to ${workspace}`,
    html: standardEmailHtml({
      brand,
      heading: `Join ${workspace}`,
      message: `You have been invited to ${brand} as ${role}. Sign in or create your account, then accept the invitation.`,
      ctaLabel: "Accept invitation",
      ctaUrl: acceptUrl,
      notice: "This secure link expires in 72 hours and can be used once.",
      siteLabel: new URL(appUrl).host,
      siteUrl: appUrl,
    }),
  };
}
