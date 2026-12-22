import { createHmac } from "crypto";

/** Sign a body the Standard Webhooks way, as the sender would. */
export function signStandardWebhook(rawBody: string, secret: string, at = Date.now(), id = "evt_1"): Headers {
  const seconds = Math.floor(at / 1000);
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${seconds}.${rawBody}`).digest("base64");
  return new Headers({ "webhook-id": id, "webhook-timestamp": String(seconds), "webhook-signature": `v1,b2xk v1,${signature}` });
}
