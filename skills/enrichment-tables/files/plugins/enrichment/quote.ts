import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

type QuoteRequest = {
  scope: string;
  credits: number;
  requiresConfirmation: boolean;
};
export type Authorization =
  | { mode: "manual"; key: string }
  | { mode: "automatic" };
const lifetime = 15 * 60_000;

function signature(
  secret: string,
  request: QuoteRequest,
  stamp: string,
  nonce: string,
) {
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        request.scope,
        request.credits,
        request.requiresConfirmation,
        stamp,
        nonce,
      ]),
    )
    .digest();
}

export function issueQuote(
  secret: string,
  request: QuoteRequest,
  now = Date.now(),
) {
  const nonce = randomUUID();
  const stamp = String(now);
  return [
    stamp,
    nonce,
    signature(secret, request, stamp, nonce).toString("hex"),
  ].join(".");
}

export function authorize(
  secret: string,
  request: QuoteRequest,
  token: string,
  confirmed: boolean,
  now = Date.now(),
): Authorization & { mode: "manual" } {
  const [stamp, nonce, mac, extra] = token.split(".");
  const time = Number(stamp);
  if (
    !stamp ||
    !nonce ||
    extra !== undefined ||
    !mac ||
    !/^[\da-f]{64}$/.test(mac) ||
    !Number.isSafeInteger(time) ||
    now < time ||
    now - time > lifetime ||
    !timingSafeEqual(
      Buffer.from(mac, "hex"),
      signature(secret, request, stamp, nonce),
    )
  ) {
    throw new Error("Request a fresh cost estimate before starting.");
  }
  if (request.requiresConfirmation && !confirmed)
    throw new Error("Confirm the cost estimate before starting.");
  return { mode: "manual", key: nonce };
}
