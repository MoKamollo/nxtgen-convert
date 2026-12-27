import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { signBillingRequest, tierName } from "../src/lib/billing-client.ts";
import { ImportError, parseContactImport } from "../src/lib/contact-import.ts";
import { appendToBody, marketingFooter, unsubscribeHeaders } from "../src/lib/marketing-email.ts";
import {
  apiFeature, featureError, limitError, matchPlan, needsJourneyOrchestration, normalizeBillingPeriod, pageUnlocked, planForLimit, planLimits, toPublicPlan,
  type LimitMetric, type PlanRow,
} from "../src/lib/plan-rules.ts";
import { chooseSender, formatSender, normalizeDomain, parseSender } from "../src/lib/sender-address.ts";

process.env.IDENTITY_HASHING_SECRET = "identity-secret-longer-than-thirty-two-characters";

/** Reads the seeded catalog from the migration, so the tests follow the real values. */
function seededPlans(): PlanRow[] {
  const sql = readFileSync(new URL("../drizzle/0014_plan_catalog.sql", import.meta.url), "utf8");
  const row = /\('(\w+)', '(\w+)', (\d+), (\d+|NULL), (\d+|NULL), (true|false), (\d+), (\d+), (\d+), (\d+|NULL), (\d+|NULL),\s*ARRAY\[[^\]]*\],\s*ARRAY\[([^\]]*)\]\)/g;
  const number = (value: string) => value === "NULL" ? null : Number(value);
  return [...sql.matchAll(row)].map((match) => ({
    key: match[1], name: match[2], sortOrder: Number(match[3]), currency: "USD", isActive: true,
    monthlyPriceCents: number(match[4]), yearlyPriceCents: number(match[5]), contactSales: match[6] === "true",
    contactLimit: number(match[7]), seatLimit: number(match[8]), aiRequestLimit: number(match[9]),
    emailSendLimit: number(match[10]), workflowMessageLimit: number(match[11]),
    features: [...match[12].matchAll(/'(\w+)'/g)].map((feature) => feature[1]),
  }));
}
const plans = seededPlans();
const plan = (key: string) => plans.find((row) => row.key === key)!;

test("the seeded catalog holds the approved prices and limits", () => {
  assert.deepEqual(plans.map((row) => [row.key, row.monthlyPriceCents, row.yearlyPriceCents, row.contactLimit, row.seatLimit, row.aiRequestLimit]), [
    ["starter", 4900, 47040, 2500, 1, 100],
    ["growth", 19900, 191040, 25000, 5, 600],
    ["agency", 94900, 911040, 200000, 15, 4000],
    ["enterprise", null, null, 1000000, 50, 15000],
  ]);
});

test("public plans show the yearly saving and never an Enterprise figure", () => {
  assert.deepEqual(plans.slice(0, 3).map((row) => [toPublicPlan(row).yearlyPricePerMonth, toPublicPlan(row).yearlySavingPercent]), [[39.2, 20], [159.2, 20], [759.2, 20]]);
  const enterprise = toPublicPlan(plan("enterprise"));
  assert.equal(enterprise.contactSales, true);
  assert.equal(/\d/.test(JSON.stringify(enterprise)), false);
});

for (const [key, next] of [["starter", "Growth"], ["growth", "Agency"], ["agency", "Enterprise"]] as const) {
  test(`${key}: every limit is refused with a 402 that names ${next}`, () => {
    const limits = planLimits(plan(key), null);
    for (const metric of ["contacts", "seats", "ai_requests", "email_sends", "workflow_messages"] as LimitMetric[]) {
      const limit = limits[metric]!;
      const error = limitError({ plans, planKey: key, planName: plan(key).name, metric, limit, used: limit, adding: 1 });
      assert.equal(error.status, 402);
      assert.equal(error.details.upgradePlan?.name, next, metric);
      assert.match(error.message, next === "Enterprise" ? /Contact sales/ : new RegExp(`Upgrade to ${next}`));
    }
  });
}

test("a large import names the plan that really fits it, and a contract can change a limit", () => {
  assert.equal(planForLimit(plans, "starter", "contacts", 60_000)?.key, "agency");
  assert.equal(planForLimit(plans, "enterprise", "contacts", 2_000_000), null);
  assert.equal(planLimits(plan("enterprise"), { contact_limit: 3_000_000 }).contacts, 3_000_000);
  assert.equal(planLimits(plan("starter"), { contact_limit: -1, seat_limit: "9" }).contacts, 2500);
});

test("features follow the plan on the server and in the menu", () => {
  assert.equal(apiFeature("/api/products/abc", "GET"), "commerce");
  assert.equal(apiFeature("/api/contacts", "POST"), null);
  assert.equal(apiFeature("/api/api-keys/1", "DELETE"), null);
  assert.equal(apiFeature("/api/api-keys", "POST"), "developer_api");
  assert.equal(featureError(plans, "loyalty").details.upgradePlan?.key, "agency");
  assert.equal(pageUnlocked("/loyalty", plan("growth").features), false);
  assert.equal(pageUnlocked("/loyalty/programs", plan("agency").features), true);
  assert.equal(pageUnlocked("/dashboard", plan("starter").features), true);
  assert.equal(needsJourneyOrchestration([{ type: "send_email" }]), false);
  assert.equal(needsJourneyOrchestration([{ type: "send_email" }, { type: "condition" }]), true);
});

test("plan names map in one place, and unknown names fall to the lowest plan", () => {
  const aliases = new Map<string, string | null>([["growth", "growth"], ["professional", null]]);
  assert.deepEqual(matchPlan(" Growth ", aliases, plans), { status: "mapped", key: "growth" });
  assert.deepEqual(matchPlan("professional", aliases, plans), { status: "pending" });
  assert.deepEqual(matchPlan("mystery", aliases, plans), { status: "unknown", key: "starter" });
  assert.equal(normalizeBillingPeriod("Annual"), "yearly");
  assert.equal(normalizeBillingPeriod("weekly"), null);
});

test("billing requests are signed and only this product's tier counts", () => {
  const base = { secret: "s", method: "get", path: "/v1/plan", query: "workspace_id=1", timestamp: "1", nonce: "abcdefghijklmnop" };
  assert.match(signBillingRequest(base), /^[0-9a-f]{64}$/);
  assert.notEqual(signBillingRequest(base), signBillingRequest({ ...base, query: "workspace_id=2" }));
  assert.equal(tierName("products.convergence.tier.growth", "convergence"), "growth");
  assert.equal(tierName("products.seo.tier.agency", "convergence"), null);
});

test("an unverified address never becomes the sender", () => {
  const platformSender = "Platform <noreply@platform.example>";
  assert.deepEqual(chooseSender({ platformSender, verifiedDomains: [], fromName: "Shop", fromEmail: "me@shop.example" }), { from: '"Shop" <noreply@platform.example>', replyTo: "me@shop.example", mode: "platform" });
  assert.equal(chooseSender({ platformSender, verifiedDomains: ["shop.example"], fromName: "Shop", fromEmail: "me@shop.example" }).from, '"Shop" <me@shop.example>');
  assert.equal(chooseSender({ platformSender, verifiedDomains: ["shop.example"], fromEmail: "me@evil.shop.example" }).mode, "platform");
  assert.throws(() => chooseSender({ platformSender: "", verifiedDomains: [] }));
  assert.equal(/[\r\n]/.test(formatSender("A\r\nBcc: x@y.example", "a@b.example")), false);
  assert.equal(parseSender("Name <a@b.example>")?.email, "a@b.example");
  assert.equal(normalizeDomain("https://Shop.Example/path"), "shop.example");
  assert.equal(normalizeDomain("localhost"), null);
});

test("marketing email carries one-click headers and a safe footer", () => {
  const headers = unsubscribeHeaders("https://app.example/u?t=1", "help@app.example");
  assert.equal(headers["List-Unsubscribe"], "<mailto:help@app.example?subject=unsubscribe>, <https://app.example/u?t=1>");
  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  const html = appendToBody("<body><p>Hi</p></body>", marketingFooter({ senderName: "A <b>", postalAddress: "1 Road\nCity", unsubscribeUrl: "https://app.example/u?a=1&t=2" }));
  assert.match(html, /A &lt;b&gt;, 1 Road, City/);
  assert.match(html, /href="https:\/\/app\.example\/u\?a=1&amp;t=2"/);
  assert.equal(html.endsWith("</body>"), true);
});

test("imports need an email and consent, and keep tags and custom fields", () => {
  const read = (csv: string, consentConfirmed = false, existing: string[] = []) => parseContactImport(csv, { consentConfirmed, existingEmails: new Set(existing) });
  assert.throws(() => read("Name,Email\nA,a@x.example"), ImportError);
  assert.throws(() => read("Name,Consent\nA,yes"), ImportError);

  const result = read('First Name,Email,Tags,Consent,Shoe Size\nAna,ANA@x.example,"vip; news",yes,38\nBo,,x,yes,40\nCy,cy@x.example,,no,41\nDi,di@x.example,,maybe,\nAna,ana@x.example,,yes,\nEd,ed@x.example,,yes,', false, ["ed@x.example"]);
  assert.equal(result.total, 6);
  assert.deepEqual(result.rows.map((row) => [row.email, row.consent]), [["ana@x.example", "granted"], ["cy@x.example", "denied"], ["di@x.example", null]]);
  assert.deepEqual(result.rows[0].tags, ["vip", "news"]);
  assert.deepEqual(result.rows[0].customFields, { "Shoe Size": "38" });
  assert.deepEqual(result.skipped, [{ row: 3, reason: "No email" }, { row: 6, reason: "Repeated in this file" }, { row: 7, reason: "Already in your contacts" }]);

  const confirmed = read("Email\na@x.example", true);
  assert.equal(confirmed.consentBasis, "confirmation");
  assert.equal(confirmed.rows[0].consent, "granted");
});
