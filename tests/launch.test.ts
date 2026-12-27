import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { signBillingRequest, tierName } from "../src/lib/billing-client.ts";
import { ImportError, parseContactImport } from "../src/lib/contact-import.ts";
import { appendToBody, marketingFooter, unsubscribeHeaders } from "../src/lib/marketing-email.ts";
import {
  apiFeature, featureError, limitError, matchPlan, needsJourneyOrchestration, normalizeBillingPeriod, pageUnlocked, pauseReason, planForLimit, planFromSignIn, planLimits, toPublicPlan,
  type LimitMetric, type PlanRow,
} from "../src/lib/plan-rules.ts";
import { chooseSender, formatSender, normalizeDomain, parseSender } from "../src/lib/sender-address.ts";

process.env.IDENTITY_HASHING_SECRET = "identity-secret-longer-than-thirty-two-characters";

/** Reads the seeded catalog from the migrations, so the tests follow the real values. */
function seededPlans(): PlanRow[] {
  const read = (name: string) => readFileSync(new URL(`../drizzle/${name}`, import.meta.url), "utf8");
  const limits = read("0017_plan_limits_and_bulk_email.sql");
  const number = (value: string) => value.startsWith("NULL") ? null : Number(value);
  const quoted = (value: string) => [...value.matchAll(/'(\w+)'/g)].map((match) => match[1]);
  const base = new Map([...read("0014_plan_catalog.sql").matchAll(/\('(\w+)', '(\w+)', (\d+), (\d+|NULL), (\d+|NULL), (true|false),[^[]*ARRAY\[[^\]]*\],\s*ARRAY\[([^\]]*)\]\)/g),
    ...limits.matchAll(/\('(free)', '(\w+)', (\d+), (\d+), (\d+), (false),\s*ARRAY\[([^\]]*)\]\)/g)].map((match) => [match[1], match]));
  const row = /\('(\w+)',\s*(\w+),\s*(\w+),\s*([\w:]+),\s*([\w:]+),\s*(\w+),\s*([\w:]+),\s*([\w:]+),\s*([\w:]+),\s*(true|false),\s*([\w:]+),\s*([\w:]+),\s*'\{(\w*)\}'/g;
  return [...limits.matchAll(row)].map((match) => {
    const [key, plan] = [match[1], base.get(match[1])!];
    return {
      key, name: plan[2], sortOrder: Number(plan[3]), currency: "USD", isActive: true,
      monthlyPriceCents: number(plan[4]), yearlyPriceCents: number(plan[5]), contactSales: plan[6] === "true",
      contactLimit: number(match[2]), emailSendLimit: number(match[3]), dailyEmailLimit: number(match[4]), seatLimit: number(match[5]),
      aiRequestLimit: number(match[6]), workflowLimit: number(match[7]), pipelineLimit: number(match[8]), clientWorkspaceLimit: number(match[9]),
      emailBadge: match[10] === "true", bouncePauseBps: number(match[11]), complaintPauseBps: number(match[12]), comingSoon: match[13] ? [match[13]] : [],
      features: [...new Set([...quoted(plan[7]), ...(key === "free" ? [] : ["sending_domain", "developer_api"])])],
    };
  });
}
const plans = seededPlans();
const plan = (key: string) => plans.find((row) => row.key === key)!;

test("the seeded catalog holds the approved prices and limits", () => {
  assert.deepEqual(plans.map((row) => [row.key, row.monthlyPriceCents, row.yearlyPriceCents, row.contactLimit, row.emailSendLimit, row.dailyEmailLimit, row.seatLimit, row.aiRequestLimit, row.workflowLimit]), [
    ["free", 0, 0, 2500, 500, 100, 2, 25, 2],
    ["starter", 4900, 47040, 10000, 40000, null, null, 1000, 20],
    ["growth", 19900, 191040, 50000, 200000, null, null, 5000, null],
    ["agency", 94900, 911040, 250000, 1000000, null, null, 20000, null],
    ["enterprise", null, null, null, null, null, null, null, null],
  ]);
});

test("public plans show the yearly saving and never an Enterprise figure", () => {
  assert.deepEqual(plans.slice(1, 4).map((row) => [toPublicPlan(row).yearlyPricePerMonth, toPublicPlan(row).yearlySavingPercent]), [[39.2, 20], [159.2, 20], [759.2, 20]]);
  const enterprise = toPublicPlan(plan("enterprise"));
  assert.equal(enterprise.contactSales, true);
  assert.equal(/\d/.test(JSON.stringify(enterprise)), false);
  assert.equal(toPublicPlan(plan("free")).monthlyPrice, 0);
});

test("every pricing card shows the same approved lines", () => {
  const lines = (key: string) => toPublicPlan(plan(key), "Acme").highlights;
  assert.deepEqual(lines("free"), ["2,500 contacts", "500 emails a month, up to 100 a day", "2 users", "25 AI requests a month", "2 simple workflows", "1 sales pipeline", 'Small "Sent with Acme" line in emails']);
  assert.deepEqual(lines("starter"), ["10,000 contacts", "40,000 emails a month", "Unlimited users", "1,000 AI requests a month", "20 simple workflows", "Your own sending domain", "API and webhooks", "No branding in your emails"]);
  assert.ok(lines("growth").includes("Unlimited workflows"));
  assert.ok(lines("agency").includes("25 client workspaces (coming soon)"));
});

const METRICS: LimitMetric[] = ["contacts", "seats", "ai_requests", "email_sends", "daily_emails", "workflows"];
for (const [key, next] of [["free", "Starter"], ["starter", "Growth"], ["growth", "Agency"], ["agency", "Enterprise"]] as const) {
  test(`${key}: every limit is refused with a 402 that names ${next}`, () => {
    const limits = planLimits(plan(key), null);
    for (const metric of METRICS.filter((name) => limits[name] !== null)) {
      const limit = limits[metric]!;
      const error = limitError({ plans, planKey: key, planName: plan(key).name, metric, limit, used: limit, adding: 1 });
      assert.equal(error.status, 402);
      assert.equal(error.details.upgradePlan?.name, next, metric);
      assert.match(error.message, next === "Enterprise" ? /Contact sales/ : new RegExp(`Upgrade to ${next}`));
    }
  });
}

test("sending pauses on high bounces or complaints, only on plans with that rule", () => {
  const free = plan("free");
  assert.equal(pauseReason(free, { sent: 100, bounces: 4, complaints: 1 }), null);
  assert.equal(pauseReason(free, { sent: 100, bounces: 5, complaints: 0 }), "bounces");
  assert.equal(pauseReason(free, { sent: 500, bounces: 5, complaints: 2 }), "complaints");
  assert.equal(pauseReason(free, { sent: 500, bounces: 24, complaints: 0 }), null);
  assert.equal(pauseReason(plan("starter"), { sent: 10, bounces: 10, complaints: 10 }), null);
});

test("a new account starts on Free, and nobody loses the plan they have", () => {
  const read = (raw: string, current: string | null, isNew: boolean, status: "mapped" | "pending" | "unknown" = "mapped") =>
    planFromSignIn({ match: status === "pending" ? { status } : { status, key: raw.toLowerCase() }, raw, unpaidName: "starter", current, isNew, plans });
  assert.equal(read("Starter", null, true), "free");
  assert.equal(read("Starter", "free", false), null);
  assert.equal(read("Starter", "starter", false), "starter");
  assert.equal(read("Growth", "free", false), "growth");
  assert.equal(read("mystery", "growth", false, "unknown"), null);
  assert.equal(read("mystery", null, true, "unknown"), "free");
  assert.equal(read("old", "growth", false, "pending"), null);
});

test("a large import names the plan that really fits it, and a contract can change a limit", () => {
  assert.equal(planForLimit(plans, "starter", "contacts", 60_000)?.key, "agency");
  assert.equal(planLimits(plan("enterprise"), { contact_limit: 3_000_000 }).contacts, 3_000_000);
  assert.equal(planLimits(plan("starter"), { contact_limit: -1, seat_limit: "9" }).contacts, 10_000);
});

test("features follow the plan on the server and in the menu", () => {
  assert.equal(apiFeature("/api/products/abc", "GET"), "commerce");
  assert.equal(apiFeature("/api/contacts", "POST"), null);
  assert.equal(apiFeature("/api/api-keys/1", "DELETE"), null);
  assert.equal(apiFeature("/api/api-keys", "POST"), "developer_api");
  assert.equal(apiFeature("/api/integrations/sending-domains", "POST"), "sending_domain");
  assert.equal(apiFeature("/api/integrations/sending-domains", "GET"), null);
  assert.equal(featureError(plans, "sending_domain").details.upgradePlan?.key, "starter");
  assert.equal(featureError(plans, "loyalty").details.upgradePlan?.key, "agency");
  assert.equal(pageUnlocked("/loyalty", plan("growth").features), false);
  assert.equal(pageUnlocked("/loyalty/programs", plan("agency").features), true);
  assert.equal(pageUnlocked("/dashboard", plan("starter").features), true);
  assert.equal(needsJourneyOrchestration([{ type: "send_email" }]), false);
  assert.equal(needsJourneyOrchestration([{ type: "send_email" }, { type: "condition" }]), true);
});

test("plan names map in one place, and unknown names fall to the lowest plan", () => {
  const aliases = new Map<string, string | null>([["growth", "growth"], ["legacy", null]]);
  assert.deepEqual(matchPlan(" Growth ", aliases, plans), { status: "mapped", key: "growth" });
  assert.deepEqual(matchPlan("legacy", aliases, plans), { status: "pending" });
  assert.deepEqual(matchPlan("mystery", aliases, plans), { status: "unknown", key: "free" });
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
