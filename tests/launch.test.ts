import assert from "node:assert/strict";
import { invitationEmail, standardEmailHtml, type StandardEmail } from "../src/lib/email-template.ts";
import { RESET_TOKEN } from "../src/lib/reset-token.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  aiConfig, aiPlanCode, askAi, readAiAnswer, readAiPlanLimits, readAiUsage, readTrialDays, signAiRequest, type AiResponse,
} from "../src/lib/ai.ts";
import {
  billingConfig, billingQuery, billingWorkspace, checkoutIsOpen, checkoutMessage, decidePlan, readBillingPlan, readCheckoutPolicy, readCheckoutSession, signBillingRequest,
} from "../src/lib/billing-client.ts";
import { ImportError, parseContactImport } from "../src/lib/contact-import.ts";
import { appendToBody, marketingFooter, unsubscribeHeaders } from "../src/lib/marketing-email.ts";
import {
  apiFeature, featureError, limitError, lowestPlanKey, needsJourneyOrchestration, normalizeBillingPeriod, pageUnlocked, pauseReason, planForLimit, planLimits, planOnTrial,
  toPublicPlan, trialIsActive, trialPlans, type LimitMetric, type PricedPlan,
} from "../src/lib/plan-rules.ts";
import { readPriceList } from "../src/lib/prices.ts";
import { invalidContactValue } from "../src/lib/identity-values.ts";
import { withoutDatabaseText } from "../src/lib/safe-error.ts";
import { chooseSender, formatSender, normalizeDomain, parseSender } from "../src/lib/sender-address.ts";

process.env.IDENTITY_HASHING_SECRET = "identity-secret-longer-than-thirty-two-characters";

/** The shape of the Command Center price list. */
const listed = (code: string, monthly: number | null, yearly: number | null, yearlyPerMonth: number | null, custom = false) => ({ code, currency: "USD", monthly, yearly, yearly_per_month: yearlyPerMonth, custom, paddle: { live: { monthly: code === "starter" ? "pri_m" : "", yearly: "" }, sandbox: { monthly: "", yearly: "" } } });
const YEARLY = { code: "yearly", kind: "yearly", type: "percent", value: 20, applies_to: ["all"], active: true };
const PRICES = { apps: { convergence: { discounts: [YEARLY], plans: [listed("free", 0, 0, 0), listed("starter", 49, 470, 39), listed("growth", 199, 1910, 159), listed("agency", 949, 9110, 759), listed("enterprise", 3999, null, null, true)] } } };
const AI_LIMITS: Record<string, number> = { free: 0, starter: 200, growth: 800, agency: 2500, enterprise: 15000 };

/** Reads the seeded catalog from the migrations, so the tests follow the real values. */
function seededPlans(): PricedPlan[] {
  const prices = readPriceList(PRICES)!;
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
      monthlyPriceCents: prices.get(key)!.monthlyPriceCents, yearlyPriceCents: prices.get(key)!.yearlyPriceCents, yearlyPerMonthCents: prices.get(key)!.yearlyPerMonthCents, yearlySavingPercent: prices.get(key)!.yearlySavingPercent, contactSales: plan[6] === "true",
      contactLimit: number(match[2]), emailSendLimit: number(match[3]), dailyEmailLimit: number(match[4]), seatLimit: number(match[5]),
      aiRequestLimit: AI_LIMITS[key], workflowLimit: number(match[7]), pipelineLimit: number(match[8]), clientWorkspaceLimit: number(match[9]),
      emailBadge: match[10] === "true", bouncePauseBps: number(match[11]), complaintPauseBps: number(match[12]), comingSoon: match[13] ? [match[13]] : [],
      features: [...new Set([...quoted(plan[7]), ...(key === "free" ? [] : ["sending_domain", "developer_api"])])],
    };
  });
}
const plans = seededPlans();
const plan = (key: string) => plans.find((row) => row.key === key)!;

test("the seeded catalog holds the approved limits", () => {
  assert.deepEqual(plans.map((row) => [row.key, row.monthlyPriceCents, row.yearlyPriceCents, row.contactLimit, row.emailSendLimit, row.dailyEmailLimit, row.seatLimit, row.workflowLimit]), [
    ["free", 0, 0, 2500, 500, 100, 2, 2],
    ["starter", 4900, 47000, 10000, 40000, null, null, 20],
    ["growth", 19900, 191000, 50000, 200000, null, null, null],
    ["agency", 94900, 911000, 250000, 1000000, null, null, null],
    ["enterprise", null, null, null, null, null, null, null],
  ]);
});

test("public plans show the yearly saving and never an Enterprise figure", () => {
  assert.deepEqual(plans.slice(1, 4).map((row) => [toPublicPlan(row).yearlyPricePerMonth, toPublicPlan(row).yearlySavingPercent]), [[39, 20], [159, 20], [759, 20]]);
  const enterprise = toPublicPlan(plan("enterprise"));
  assert.equal(enterprise.contactSales, true);
  assert.equal(/\d/.test(JSON.stringify(enterprise)), false);
  assert.equal(toPublicPlan(plan("free")).monthlyPrice, 0);
});

test("every pricing card shows the same approved lines", () => {
  const lines = (key: string) => toPublicPlan(plan(key), "Acme").highlights;
  assert.deepEqual(lines("free"), ["2,500 contacts", "500 emails a month, up to 100 a day", "2 users", "2 simple workflows", "1 sales pipeline", 'Small "Sent with Acme" line in emails']);
  assert.deepEqual(lines("starter"), ["10,000 contacts", "40,000 emails a month", "Unlimited users", "200 AI requests a month", "20 simple workflows", "Your own sending domain", "API and webhooks", "No branding in your emails"]);
  assert.ok(lines("growth").includes("Unlimited workflows"));
  assert.ok(lines("agency").includes("25 client workspaces (coming soon)"));
});

const METRICS: LimitMetric[] = ["contacts", "seats", "email_sends", "daily_emails", "workflows"];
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

test("the lowest active plan is the free one, and billing periods have one spelling", () => {
  assert.equal(lowestPlanKey(plans), "free");
  assert.equal(normalizeBillingPeriod("Annual"), "yearly");
  assert.equal(normalizeBillingPeriod("weekly"), null);
});

test("billing requests are signed exactly like the other products sign them", () => {
  // Made with PHP: hash_hmac("sha256", implode("\n", ["GET", path, query, ts, nonce, hash("sha256", "")]), secret)
  const base = { secret: "s".repeat(32), method: "get", path: "/v1/plan", query: "workspace_id=tenant-1", timestamp: "1700000000", nonce: "abcdefghijklmnop" };
  assert.equal(signBillingRequest(base), "e408e3929199f23eb22e5f9a779b866e78f4a427b908c690a1bce56e38e1c475");
  assert.notEqual(signBillingRequest(base), signBillingRequest({ ...base, body: "{}" }));
  assert.equal(billingQuery({ b: "x y", a: "(1)~*" }), "a=%281%29~%2A&b=x%20y");
});

const live = { BILLING_MODE: "enforce", BILLING_BASE_URL: "https://billing.example/", BILLING_KEY_ID: "k", BILLING_KEY_SECRET: "s".repeat(32), PADDLE_CLIENT_TOKEN: "t" };
test("checkout opens only in enforce mode with every setting present", () => {
  assert.equal(billingConfig({}).mode, "off");
  assert.equal(billingConfig({ BILLING_MODE: "on" }).mode, "off");
  assert.equal(checkoutIsOpen(billingConfig(live)), true);
  for (const change of [{ BILLING_MODE: "managed" }, { BILLING_MODE: "shadow" }, { PADDLE_CLIENT_TOKEN: "" }, { BILLING_KEY_SECRET: "short" }, { BILLING_BASE_URL: "http://billing.example" }]) {
    assert.equal(checkoutIsOpen(billingConfig({ ...live, ...change })), false, JSON.stringify(change));
  }
  assert.equal(billingConfig({ BILLING_TIMEOUT_SECONDS: "90" }).timeoutMs, 5_000);
  assert.equal(billingConfig({}).paddleEnvironment, "sandbox");
});

test("only a clear answer from billing counts as a plan", () => {
  const keys = plans.map((row) => row.key);
  const read = (status: number, body: Record<string, unknown>) => readBillingPlan({ status, body }, keys);
  assert.deepEqual(read(200, { top_tier: "products.convergence.tier.growth", billing_managed: true }), { plan: "growth", managed: true });
  assert.deepEqual(read(200, { top_tier: null, billing_managed: true }), { plan: null, managed: true });
  assert.deepEqual(read(403, { error: "WORKSPACE_NOT_LINKED" }), { plan: null, managed: false });
  assert.equal(read(403, { error: "BAD_SIGNATURE" }), null);
  assert.equal(read(200, { top_tier: "products.seo_center.tier.agency" }), null);
  assert.equal(read(200, { top_tier: "products.convergence.tier.mystery" }), null);
  assert.equal(read(503, {}), null);
  assert.equal(readBillingPlan(null, keys), null);
});

test("each billing mode changes only what it may", () => {
  const paid = { plan: "growth", managed: true }, none = { plan: null, managed: false };
  const decide = (mode: "off" | "shadow" | "managed" | "enforce", view: typeof paid | typeof none | null, source = "space") => decidePlan({ mode, view, source, freePlan: "free" });
  assert.deepEqual(decide("off", paid), {});
  assert.deepEqual(decide("shadow", paid), {});
  assert.deepEqual(decide("enforce", paid), { save: "growth" });
  assert.deepEqual(decide("enforce", none), { save: "free" });
  assert.deepEqual(decide("enforce", null, "billing"), {}, "an outage keeps the last known plan");
  assert.deepEqual(decide("enforce", none, "manual"), {}, "a plan set by hand stays");
  assert.deepEqual(decide("managed", none), {}, "an old workspace without a subscription is left alone");
  assert.deepEqual(decide("managed", paid), { save: "growth" });
  assert.deepEqual(decide("managed", none, "billing"), { save: "free" });
  assert.deepEqual(decide("managed", null, "billing"), { use: "free" });
});

test("checkout refuses a wrong price, environment or policy link", () => {
  const tenant = "a".repeat(32);
  assert.deepEqual(billingWorkspace("org-1", tenant), { workspaceId: `tenant-${tenant}`, tenantId: tenant });
  assert.deepEqual(billingWorkspace("org-1", "not-hex"), { workspaceId: "org-1", tenantId: "" });
  const expected = { period: "monthly" as const, amountCents: 4900, currency: "USD", environment: "sandbox" };
  const body = { billing_period: "monthly", amount_minor_units: 4900, currency: "USD", environment: "sandbox", provider_price_id: "pri_1", custom_data: { intent_token: "i" } };
  assert.deepEqual(readCheckoutSession({ status: 201, body }, expected), { priceId: "pri_1", customData: { intent_token: "i" } });
  assert.deepEqual(readCheckoutSession({ status: 201, body: { ...body, amount_minor_units: 9900 } }, expected), { error: "OFFER_PRICE_MISMATCH" });
  assert.deepEqual(readCheckoutSession({ status: 201, body: { ...body, environment: "live" } }, expected), { error: "ENVIRONMENT_MISMATCH" });
  assert.deepEqual(readCheckoutSession({ status: 201, body }, { ...expected, listPriceId: "pri_2" }), { error: "OFFER_PRICE_MISMATCH" });
  assert.equal("error" in readCheckoutSession({ status: 201, body }, { ...expected, listPriceId: "pri_1" }), false);
  assert.deepEqual(readCheckoutSession({ status: 409, body: { error: "OFFER_INACTIVE" } }, expected), { error: "OFFER_INACTIVE" });
  assert.deepEqual(readCheckoutSession(null, expected), { error: "BILLING_UNAVAILABLE" });
  for (const code of ["OFFER_INACTIVE", "WORKSPACE_LINK_CONFLICT", "POLICY_ACCEPTANCE_REQUIRED"]) assert.notEqual(checkoutMessage(code), checkoutMessage("SOMETHING_ELSE"));
  const links = { termsUrl: "https://a.example/terms", refundUrl: "https://a.example/refund" };
  const policy = { revision: "f".repeat(64), terms_url: links.termsUrl, refund_url: links.refundUrl };
  assert.equal(readCheckoutPolicy({ status: 200, body: policy }, links)?.revision, policy.revision);
  assert.equal(readCheckoutPolicy({ status: 200, body: { ...policy, refund_url: "https://b.example" } }, links), null);
});

test("AI requests are signed exactly like the PHP client signs them", () => {
  // Made with PHP: hash_hmac("sha256", implode("\n", ["NXA1", "POST", path, "", ts, nonce, hash("sha256", body)]), secret)
  const base = { secret: "s".repeat(32), method: "post", path: "/v1/chat", timestamp: "1700000000", nonce: "abcdefghijklmnop", body: '{"a":1}' };
  assert.equal(signAiRequest(base), "2ce0f8ef33828b8564485ab5e463562705a53ea8760761b643750bd3a0caad35");
  assert.notEqual(signAiRequest(base), signAiRequest({ ...base, body: "{}" }));
  assert.equal(aiConfig({}), null);
  assert.equal(aiConfig({ AI_SERVICE_SECRET: "short", AI_SERVICE_URL: "https://ai.example" }), null);
  assert.equal(aiConfig({ AI_SERVICE_SECRET: "s".repeat(32), AI_SERVICE_URL: "http://ai.example" }), null);
  assert.equal(aiConfig({ AI_SERVICE_SECRET: "s".repeat(32) }), null);
  assert.equal(aiConfig({ AI_SERVICE_SECRET: "s".repeat(32), AI_SERVICE_URL: "https://ai.example/" })?.baseUrl, "https://ai.example");
});

test("the real plan code is sent, trial during a trial, owner for the owner's workspaces", () => {
  const env = { AI_OWNER_WORKSPACE_IDS: "owner-1, OWNER-2" };
  for (const planKey of ["free", "starter", "growth", "agency", "enterprise"]) assert.equal(aiPlanCode("customer", { planKey, onTrial: false }, env), planKey);
  assert.equal(aiPlanCode("customer", { planKey: "growth", onTrial: true }, env), "trial");
  assert.equal(aiPlanCode("owner-2", { planKey: "growth", onTrial: true }, env), "owner");
  assert.equal(aiPlanCode("customer", { planKey: null, onTrial: false }, {}), "free");
});

test("one signed AI call, and every refusal has words for the user", async (context) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  context.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ ok: true, text: "Hello" })); });
  process.env.AI_SERVICE_SECRET = "s".repeat(32);
  process.env.AI_SERVICE_URL = "https://ai.example";
  assert.equal(await askAi({ workspace: "w", plan: "trial", feature: "assistant", messages: [{ role: "user", content: "Hi" }], maxTokens: 10, json: true }), "Hello");
  delete process.env.AI_SERVICE_SECRET;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://ai.example/v1/chat");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { messages: [{ role: "user", content: "Hi" }], workspace: "w", plan: "trial", feature: "assistant", max_tokens: 10, json: true });
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["X-NXA-Key"], "convergence");
  assert.equal(headers["X-NXA-Signature"], signAiRequest({ secret: "s".repeat(32), method: "POST", path: "/v1/chat", timestamp: headers["X-NXA-Timestamp"], nonce: headers["X-NXA-Nonce"], body: String(calls[0].init.body) }));
  await assert.rejects(askAi({ workspace: "w", plan: "free", feature: "assistant", messages: [], maxTokens: 10 }), { code: "not_configured", status: 503 });
  assert.equal(calls.length, 1, "no secret, no request");
  const fails = (response: AiResponse | null, expected: { code: string; status: number; message?: string }) => assert.throws(() => readAiAnswer(response), expected);
  fails({ status: 429, body: { ok: false, error: "plan_limit_reached", notice: { message: "All used" } } }, { code: "plan_limit_reached", status: 402, message: "All used" });
  fails({ status: 503, body: { error: "busy", notice: { message: "Busy" } } }, { code: "busy", status: 503, message: "Busy" });
  fails({ status: 403, body: { error: "app_disabled", notice: { message: "Off" } } }, { code: "app_disabled", status: 503, message: "Off" });
  fails({ status: 401, body: { error: "bad_signature" } }, { code: "bad_signature", status: 503, message: "AI is not set up yet" });
  fails({ status: 422, body: { error: "refused" } }, { code: "refused", status: 422 });
  fails({ status: 200, body: { ok: true, text: " " } }, { code: "empty_answer", status: 502 });
  fails(null, { code: "no_answer", status: 503 });
});

test("AI counts, limits and the trial length come only from the service", () => {
  assert.deepEqual(readAiUsage({ status: 200, body: { ok: true, usage: { uses: 3, limit: 30, period: "whole_trial" } } }), { used: 3, limit: 30, wholeTrial: true });
  assert.deepEqual(readAiUsage({ status: 200, body: { ok: true, usage: { uses: 3, limit: null, period: "month" } } }), { used: 3, limit: null, wholeTrial: false });
  assert.equal(readAiUsage(null), null);
  assert.equal(readTrialDays({ status: 200, body: { ok: true, trial_days: 21 } }), 21);
  assert.equal(readTrialDays({ status: 200, body: { ok: true, trial_days: 0 } }), 0);
  assert.equal(readTrialDays({ status: 200, body: { ok: true, trial_days: null } }), null);
  assert.equal(readTrialDays(null), null);
  assert.deepEqual([...readAiPlanLimits({ status: 200, body: { ok: true, plans: { free: 0, owner: null, odd: "x" } } })!], [["free", 0], ["owner", null]]);
});

test("prices come only from the Command Center list, and an unreadable list shows none", () => {
  const list = readPriceList(PRICES)!;
  assert.deepEqual([...list].map(([key, row]) => [key, row.monthlyPriceCents, row.yearlyPriceCents]), [["free", 0, 0], ["starter", 4900, 47000], ["growth", 19900, 191000], ["agency", 94900, 911000], ["enterprise", null, null]]);
  assert.equal(list.get("starter")!.paddle.live.monthly, "pri_m");
  const saving = (discount: object, code = "starter") => readPriceList({ apps: { convergence: { ...PRICES.apps.convergence, discounts: [{ ...YEARLY, ...discount }] } } })!.get(code)!.yearlySavingPercent;
  assert.deepEqual([saving({}), saving({ active: false }), saving({ value: 15 }), saving({ applies_to: ["growth"] }), saving({ applies_to: ["growth"] }, "growth"), saving({ kind: "coupon" })], [20, null, 15, null, 20, null], "only an active yearly discount is shown");
  assert.equal(readPriceList({ apps: { convergence: { plans: [listed("starter", 49, 470.4, 39.2)] } } })!.get("starter")!.yearlyPriceCents, null, "an amount with cents is not a price");
  for (const bad of [null, {}, { apps: {} }, { apps: { convergence: { plans: [] } } }, { apps: { convergence: { plans: [{ code: "free" }] } } }]) assert.equal(readPriceList(bad), null);
  const unpriced = toPublicPlan({ ...plan("starter"), monthlyPriceCents: null, yearlyPriceCents: null, aiRequestLimit: undefined });
  assert.deepEqual([unpriced.priceUnavailable, unpriced.contactSales, unpriced.monthlyPrice, unpriced.yearlyPrice, unpriced.contactLimit], [true, false, null, null, 10000]);
  assert.equal(unpriced.highlights.some((line) => /AI/.test(line)), false);
});

test("a trial runs to its saved end date, and only from the plan it started on", () => {
  const trial = { planKey: "growth", basePlanKey: "free", startedAt: new Date("2027-01-01T00:00:00Z"), endsAt: new Date("2027-01-15T00:00:00Z") };
  assert.equal(trialIsActive(trial, "free", new Date("2027-01-14T23:59:59Z")), true);
  assert.equal(trialIsActive(trial, "free", new Date("2027-01-15T00:00:00Z")), false);
  assert.equal(trialIsActive(trial, "starter", new Date("2027-01-02T00:00:00Z")), false, "a purchase ends the trial");
  assert.equal(trialIsActive({ ...trial, endsAt: new Date("2027-03-01T00:00:00Z") }, "free", new Date("2027-02-01T00:00:00Z")), true, "any saved length counts");
  assert.equal(trialIsActive(null, "free"), false);
  const keys = (base: string | null) => trialPlans(plans, base).map((row) => row.key);
  assert.deepEqual([keys("free"), keys("starter"), keys("growth"), keys("agency"), keys("enterprise"), keys(null)], [["starter", "growth", "agency"], ["growth"], ["agency"], [], [], []]);
});

test("a trial opens features but never bulk email", () => {
  const tried = planOnTrial(plan("agency"), plan("free"));
  assert.deepEqual([tried.key, tried.contactLimit, tried.features], ["agency", 250000, plan("agency").features]);
  assert.deepEqual([tried.emailSendLimit, tried.dailyEmailLimit, tried.emailBadge, tried.bouncePauseBps], [500, 100, true, plan("free").bouncePauseBps]);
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

test("database text never reaches a customer", async () => {
  const cleaned = await withoutDatabaseText(Response.json({ error: 'Failed query: insert into "contacts" params: a@x.example' }, { status: 400 }));
  assert.equal(cleaned.status, 400);
  assert.doesNotMatch(await cleaned.text(), /Failed query|a@x\.example/);
  const normal = Response.json({ error: "Name is required" }, { status: 400 });
  assert.equal(await withoutDatabaseText(normal), normal);
});

test("a mistyped email or phone number is explained", () => {
  assert.equal(invalidContactValue({ email: "a@x.example", phone: "+1 555 010 0000" }), null);
  assert.equal(invalidContactValue({ email: "", phone: null }), null);
  assert.match(String(invalidContactValue({ email: "nope" })), /email/);
  assert.match(String(invalidContactValue({ phone: "12" })), /phone/);
});

test("only the exact token shape opens the reset form", () => {
  assert.ok(RESET_TOKEN.test("0123456789abcdef".repeat(4)));
  for (const bad of ["", "a".repeat(63), "a".repeat(65), "A".repeat(64), `${"a".repeat(64)}\n`, "<script>"]) assert.ok(!RESET_TOKEN.test(bad), JSON.stringify(bad));
});

test("the app's email design equals the shared NxtGen template", () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/standard-email.json", import.meta.url), "utf8")) as Record<string, { data: Record<string, string>; html: string }>;
  for (const [name, { data, html }] of Object.entries(cases)) {
    const email = Object.fromEntries(Object.entries(data).map(([key, value]) => [key.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase()), value])) as StandardEmail;
    // PHP writes an apostrophe as &#039; and this app as &#39;. Both show the same.
    assert.equal(standardEmailHtml(email, 2026), html.replaceAll("&#039;", "&#39;"), name);
  }
});

test("the invitation keeps its words and link, and treats names as text", () => {
  const acceptUrl = "https://app.example/invite/accept?token=a%2Bb";
  const { subject, html } = invitationEmail({ brand: "NxtGen Convergence", workspace: "<b>Acme</b>", role: "admin", acceptUrl, appUrl: "https://app.example" });
  assert.equal(subject, "Invitation to <b>Acme</b>");
  assert.ok(html.includes("NXTGEN_EMAIL_TEMPLATE") && html.includes(`href="${acceptUrl}"`) && html.includes("&lt;b&gt;Acme") && !html.includes("<b>Acme"));
  for (const words of ["You have been invited to NxtGen Convergence as admin.", "Sign in or create your account, then accept the invitation.", "Accept invitation", "This secure link expires in 72 hours and can be used once."]) assert.ok(html.includes(words), words);
});
