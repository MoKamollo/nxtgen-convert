import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createSign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readSesEvent } from "../src/lib/ses-events.ts";
import { missingSesSettings, shouldHoldEmail } from "../src/lib/ses.ts";
import { amazonSnsUrl, snsTextToSign, verifySnsMessage, type SnsMessage } from "../src/lib/sns.ts";

const TOPIC = "arn:aws:sns:eu-west-1:123456789012:events";
let folder = "", key = "", certificate = "";
before(() => {
  folder = mkdtempSync(join(tmpdir(), "sns-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=sns.amazonaws.com", "-keyout", join(folder, "k.pem"), "-out", join(folder, "c.pem")], { stdio: "ignore" });
  key = readFileSync(join(folder, "k.pem"), "utf8");
  certificate = readFileSync(join(folder, "c.pem"), "utf8");
});
after(() => rmSync(folder, { recursive: true, force: true }));

function signed(change: SnsMessage = {}): SnsMessage {
  const message: SnsMessage = {
    Type: "Notification", MessageId: "m1", TopicArn: TOPIC, Message: "{}", Timestamp: new Date().toISOString(),
    SignatureVersion: "2", SigningCertURL: "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-1.pem", ...change,
  };
  return { ...message, Signature: createSign("RSA-SHA256").update(snsTextToSign(message)!).sign(key, "base64") };
}
const verify = (message: SnsMessage) => verifySnsMessage(message, TOPIC, async () => certificate);

test("only a fresh message signed by Amazon for our topic is accepted", async () => {
  assert.equal(await verify(signed()), true);
  assert.equal(await verify({ ...signed(), Message: "{\"changed\":true}" }), false);
  assert.equal(await verify(signed({ TopicArn: `${TOPIC}-other` })), false);
  assert.equal(await verify(signed({ Timestamp: "2020-01-01T00:00:00.000Z" })), false);
  assert.equal(await verify(signed({ SigningCertURL: "https://sns.eu-west-1.amazonaws.com.evil.example/a.pem" })), false);
  assert.equal(amazonSnsUrl("http://sns.eu-west-1.amazonaws.com/a.pem"), null);
  assert.equal(amazonSnsUrl("https://user@sns.eu-west-1.amazonaws.com/a.pem"), null);
});

test("SES events become delivery states, and a full mailbox is not a bad address", () => {
  const event = (eventType: string, extra: object = {}, tags: object = { nxtgen_org_id: ["o1"], nxtgen_delivery_id: ["d1"] }) =>
    readSesEvent("m1", JSON.stringify({ eventType, mail: { messageId: "s1", timestamp: "2026-12-01T00:00:00.000Z", destination: ["a@b.example"], tags }, ...extra }));
  assert.equal(event("Delivery")?.event.status, "delivered");
  const hard = event("Bounce", { bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "a@b.example", diagnosticCode: "550 unknown" }] } });
  assert.deepEqual([hard?.event.status, hard?.event.type, hard?.event.error, hard?.event.recipients], ["bounced", "ses.bounce", "550 unknown", ["a@b.example"]]);
  assert.equal(event("Bounce", { bounce: { bounceType: "Transient" } })?.event.type, "ses.bounce_temporary");
  assert.equal(event("Complaint", { complaint: {} })?.event.status, "complained");
  assert.equal(event("Open"), null);
  assert.equal(event("Delivery", {}, {}), null);
  assert.equal(readSesEvent("m1", "not json"), null);
});

test("an email waits when Amazon refuses it for our reasons, and never after an unclear result", () => {
  assert.equal(shouldHoldEmail(Object.assign(new Error("x"), { name: "TooManyRequestsException" })), true);
  assert.equal(shouldHoldEmail(Object.assign(new Error("x"), { code: "ECONNREFUSED" })), true);
  assert.equal(shouldHoldEmail(Object.assign(new Error("x"), { name: "TimeoutError" })), false);
  assert.equal(shouldHoldEmail(Object.assign(new Error("x"), { name: "MessageRejected" })), false);
});

test("missing SES settings are named", () => {
  delete process.env.SES_REGION;
  assert.ok(missingSesSettings().includes("SES_REGION"));
});
