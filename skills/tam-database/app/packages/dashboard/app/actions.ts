"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { Graphed } from "@graphed-inc/sdk";
import { getDb, teamWrite } from "@app/core";
import { createAccountRequest, processAccountRequest } from "@app/core/tam/account-requests";
import { reviewCandidate } from "@app/core/tam/factors-gate";
import { REP_FLAGS, clearRepFlag, setRepFlag, type RepFlag } from "@app/core/tam/flags";
import { readShipped, writeShipped } from "@app/core/tam/integration-gaps";
import { SLUG_PATTERN, shipIntegration, unshipIntegration } from "@app/core/tam/integrations";
import { parseFilters } from "@app/core/tam/query";
import { saveSegment } from "@app/core/tam/segments";
import { ADMIN_COOKIE, ADMIN_SESSION_MS, adminConfigured, checkAdminKey, isAdmin, newAdminSession, takeLoginAttempt } from "@/lib/admin";
import { viewerLabel } from "@/lib/viewer";

// Team-side writes. Each goes through teamWrite(), whose database role can only
// insert segments / exports / refresh requests — except enrichAccountAction, the
// one capped path from the team UI to paid enrichment.

/** Who to log for a team action (lib/viewer.ts: "<company> team"; no client header is trusted as identity). */
function who(): string {
  return viewerLabel();
}

export async function saveSegmentAction(form: FormData): Promise<void> {
  const name = String(form.get("name") ?? "").trim().slice(0, 120);
  if (!name) throw new Error("Segment name is required.");
  const parsed = parseFilters(new URLSearchParams(String(form.get("filters") ?? "")));
  if (!parsed.ok) throw new Error(parsed.error);
  const by = who();
  const seg = await teamWrite((trx) => saveSegment(trx, { name, description: String(form.get("description") ?? "") || null, filters: parsed.filters, by }));
  redirect(`/segments?saved=${seg.slug}&v=${seg.version}`);
}

/**
 * Self-serve account enrichment. Unlike the team writes above, this runs
 * on the owner pool: it saves the request, then processes it in this server process —
 * bounded by the per-request cap, the kill switch and the daily/monthly limits in core.
 */
export async function enrichAccountAction(form: FormData): Promise<void> {
  const accountId = String(form.get("account_id") ?? "");
  if (!/^\d+$/.test(accountId)) throw new Error("bad account id");
  const text = String(form.get("request") ?? "").trim().slice(0, 1000);
  if (text.length < 3) throw new Error("Say what you want to find out about this account.");
  const by = who();
  const db = getDb();
  const requestId = await createAccountRequest(db, accountId, text, by);
  void processAccountRequest(db, new Graphed(), requestId).catch((e) => console.error(`account request ${requestId}:`, e));
  redirect(`/accounts/${accountId}?req=${requestId}`);
}

export async function adminLoginAction(form: FormData): Promise<void> {
  const key = String(form.get("key") ?? "");
  if (!adminConfigured()) redirect("/admin?error=not_configured");
  if (!takeLoginAttempt()) redirect("/admin?error=too_many");
  if (!checkAdminKey(key)) redirect("/admin?error=wrong_key");
  cookies().set(ADMIN_COOKIE, newAdminSession()!, { httpOnly: true, secure: true, sameSite: "strict", maxAge: ADMIN_SESSION_MS / 1000, path: "/" });
  redirect("/admin");
}

export async function adminLogoutAction(): Promise<void> {
  cookies().delete(ADMIN_COOKIE);
  redirect("/");
}

/** Admin: approve or reject a Factors ICP-gate candidate (owner pool; the team role can't change accounts). */
export async function reviewCandidateAction(form: FormData): Promise<void> {
  if (!isAdmin()) redirect("/admin");
  const domain = String(form.get("domain") ?? "").trim().toLowerCase();
  const decision = String(form.get("decision") ?? "");
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || undefined;
  if (!/^[a-z0-9.-]+$/.test(domain) || !["approve", "reject"].includes(decision)) throw new Error("bad review");
  if (decision === "reject" && !note) redirect(`/factors?done=${encodeURIComponent(`Add a reason to reject ${domain}`)}`);
  await reviewCandidate(getDb(), domain, decision as "approve" | "reject", "admin", note);
  redirect(`/factors?done=${encodeURIComponent(`${domain} ${decision === "approve" ? "added to the TAM" : "removed — it won't be added again"}`)}`);
}

/** Admin: mark an integration as shipped (or change its date or note). Accounts that asked for it light up the "We built what they asked for" play. */
export async function shipIntegrationAction(form: FormData): Promise<void> {
  if (!isAdmin()) redirect("/admin");
  const slug = String(form.get("slug") ?? "").trim().toLowerCase();
  const date = String(form.get("date") ?? "").trim();
  const note = String(form.get("note") ?? "").trim().slice(0, 300);
  if (!SLUG_PATTERN.test(slug) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) redirect("/admin?error=bad_integration");
  const db = getDb();
  await writeShipped(db, shipIntegration(await readShipped(db), { slug, shipped_at: date, note }));
  redirect("/admin");
}

/** Admin: take an integration off the shipped list. */
export async function unshipIntegrationAction(form: FormData): Promise<void> {
  if (!isAdmin()) redirect("/admin");
  const slug = String(form.get("slug") ?? "").trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) redirect("/admin?error=bad_integration");
  const db = getDb();
  await writeShipped(db, unshipIntegration(await readShipped(db), slug));
  redirect("/admin");
}

/**
 * One-click account flags: bad fit (hidden everywhere), wrong data (listed on /admin), not now (off /top
 * for 30 days). Owner pool like enrichAccountAction: the team role can't change accounts. Anyone signed in can set or clear one.
 */
export async function setFlagAction(form: FormData): Promise<void> {
  const accountId = String(form.get("account_id") ?? "");
  const flag = String(form.get("flag") ?? "");
  if (!/^\d+$/.test(accountId) || !(REP_FLAGS as readonly string[]).includes(flag)) throw new Error("bad flag");
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  await setRepFlag(getDb(), accountId, flag as RepFlag, who(), note);
  revalidatePath(`/accounts/${accountId}`);
  redirect(`/accounts/${accountId}`);
}

export async function clearFlagAction(form: FormData): Promise<void> {
  const accountId = String(form.get("account_id") ?? "");
  if (!/^\d+$/.test(accountId)) throw new Error("bad account id");
  await clearRepFlag(getDb(), accountId, who());
  revalidatePath(`/accounts/${accountId}`);
  redirect(`/accounts/${accountId}`);
}
