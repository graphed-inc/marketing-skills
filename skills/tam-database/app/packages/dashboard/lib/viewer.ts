import { companyName } from "@app/core/tam/company";

// Who is using the dashboard. Every teammate signs in to Graphed, but the Graphed gateway does not document a header
// that carries the signed-in user, and any header a client sends could be forged. So no request header is trusted
// as an identity: every team action is logged as "<company> team". When the platform documents a gateway-set
// identity header, read only that one here.

export function viewerEmail(): string | null {
  return null;
}

/** A display label for logs: "<company> team". */
export function viewerLabel(): string {
  return viewerEmail() ?? `${companyName()} team`;
}
