import { LOST_REASON_LABEL, PAIN_LABEL, type LostReason, type PainTag } from "@app/core/tam/call-taxonomy";
import { companyName } from "@app/core/tam/company";
import { signupField } from "@app/core/tam/hubspot";
import { knownTool, lostToLabel, nextRenewalInfo } from "@app/core/tam/why-now";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Row = {
  call_tool: string | null; call_tool_at: Date | null; call_renewal: Date | null; call_renewal_basis: string | null; call_evaluating: string[] | null;
  call_pains: string[] | null; call_trigger: string | null; call_quote: string | null; call_last_at: Date | null;
  crm_lost_to: string | null; crm_lost_at: Date | null; crm_competitor_renewal: Date | null;
  call_pain_tags: string[] | null; lost_reason: string | null; lost_reason_detail: string | null; lost_reason_rep: string | null; lost_reason_differs: boolean | null;
  lost_reason_basis: string | null; lost_reason_to: string | null; lost_reason_at: Date | null; lost_revisit: Date | null; lost_revisit_when: string | null;
  money_hire_name: string | null; money_hire_title: string | null; money_hire_start: Date | null;
  champion_name: string | null; champion_title: string | null; champion_from: string | null; champion_start: Date | null;
  store_breakout: string[] | null; store_plan: string | null; store_visits: number | null; store_visits_growth: string | null; store_tags: string[] | null; social_followers_max: number | null;
  store_growth: string[] | null; store_checked_at: Date | null;
  signup_at: Date | null; signup_name: string | null; signup_title: string | null; signup_email: string | null;
  app_score: number | null; app_flag: boolean | null; app_integration: string | null;
};

const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const month = (d: Date | string) => new Date(d).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span>{children}</span>
    </div>
  );
}

/** What sales calls, hires, moved champions and store growth say about this account. Hidden when empty. */
export function AccountSignals({ a }: { a: Row }) {
  const renewal = nextRenewalInfo(a);
  const hasCalls = !!a.call_last_at || !!a.lost_reason || !!a.call_tool;
  const hasPeople = !!a.money_hire_name || !!a.champion_name;
  const hasStore = !!a.store_breakout?.length || !!a.store_growth?.length || !!a.store_plan || !!a.store_visits;
  const hasSignup = !!a.signup_at || a.app_score !== null || a.app_flag !== null;
  if (!hasCalls && !hasPeople && !hasStore && !hasSignup && !renewal) return null;
  const tool = knownTool(a) ?? a.call_tool;
  const realTo = a.lost_reason_to && a.lost_reason_to === tool;
  const score = signupField("score");
  const flag = signupField("flag");
  const integration = signupField("integration");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Signals</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {hasSignup && (
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{companyName()} sign-up</p>
            {a.signup_at && (
              <Line label="Signed up free">
                {day(a.signup_at)}
                {a.signup_name ? <span className="text-muted-foreground"> · {[a.signup_name, a.signup_title].filter(Boolean).join(", ")}</span> : null}
              </Line>
            )}
            {a.app_score !== null ? <Line label={score.label}>{a.app_score.toLocaleString()}</Line> : null}
            {a.app_flag !== null ? <Line label={flag.label}>{a.app_flag ? "Yes" : "No"}</Line> : null}
            {a.app_integration && <Line label={integration.label}>{a.app_integration}</Line>}
          </div>
        )}
        {(hasCalls || renewal) && (
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Competitive</p>
            {tool && (
              <Line label="Current tool">
                {lostToLabel(tool)}
                <span className="text-muted-foreground">
                  {realTo ? ` · lost the deal to it ${day(a.lost_reason_at)}` : a.crm_lost_to === tool ? ` · lost the deal to it ${day(a.crm_lost_at)}` : a.call_tool_at ? ` · named on a call ${day(a.call_tool_at)}` : ""}
                </span>
              </Line>
            )}
            {renewal && (
              <Line label="Next renewal">
                {month(renewal.date)}{" "}
                <Badge variant={renewal.estimated ? "outline" : "secondary"}>{renewal.estimated ? "estimated: anniversary of when they'd have started with us" : "date they gave us"}</Badge>
              </Line>
            )}
            {a.call_evaluating?.length ? <Line label="Compared us with">{a.call_evaluating.map(lostToLabel).join(", ")}</Line> : null}
            {a.call_trigger && <Line label="Why they looked">{a.call_trigger}</Line>}
            {a.lost_reason && (
              <Line label="Why we lost">
                <span className="inline-flex flex-wrap items-center gap-1">
                  <Badge variant="secondary">{LOST_REASON_LABEL[a.lost_reason as LostReason] ?? a.lost_reason}</Badge>
                  {a.lost_reason_to && !realTo ? <span>to {lostToLabel(a.lost_reason_to)}</span> : null}
                  {a.lost_reason_differs && a.lost_reason_rep ? <Badge variant="outline">rep picked: {a.lost_reason_rep}</Badge> : null}
                </span>
                {a.lost_reason_detail && <span className="block">{a.lost_reason_detail}</span>}
                <span className="block text-muted-foreground">
                  {[a.lost_reason_at ? `lost ${day(a.lost_reason_at)}` : null, a.lost_reason_basis === "call" ? "from the sales calls" : a.lost_reason_basis === "rep_note" ? "from the rep's notes" : "rep's picklist only"].filter(Boolean).join(" · ")}
                </span>
              </Line>
            )}
            {(a.lost_revisit || a.lost_revisit_when) && (
              <Line label="Come back">{[a.lost_revisit ? month(a.lost_revisit) : null, a.lost_revisit_when].filter(Boolean).join(" · ")}</Line>
            )}
            {a.call_pain_tags?.length || a.call_pains?.length ? (
              <Line label="Pains">
                {a.call_pain_tags?.length ? (
                  <span className="mb-1 flex flex-wrap gap-1">{a.call_pain_tags.map((t) => <Badge key={t} variant="outline">{PAIN_LABEL[t as PainTag] ?? t}</Badge>)}</span>
                ) : null}
                {a.call_pains?.length ? <span className="block">{a.call_pains.join(" · ")}</span> : null}
              </Line>
            ) : null}
            {a.call_quote && <Line label="In their words"><span className="italic">&ldquo;{a.call_quote}&rdquo;</span></Line>}
            {a.call_last_at && <Line label="Last call or note">{day(a.call_last_at)}</Line>}
          </div>
        )}
        {hasPeople && (
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">People</p>
            {a.money_hire_name && (
              <Line label="New key hire">{a.money_hire_name}, {a.money_hire_title}{a.money_hire_start ? <span className="text-muted-foreground"> · started {month(a.money_hire_start)}</span> : null}</Line>
            )}
            {a.champion_name && (
              <Line label="Customer champion">{a.champion_name}{a.champion_title ? `, ${a.champion_title}` : ""} <span className="text-muted-foreground">· previously at our customer {a.champion_from}{a.champion_start ? `, here since ${month(a.champion_start)}` : ""}</span></Line>
            )}
          </div>
        )}
        {hasStore && (
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Store growth</p>
            {a.store_breakout?.length ? <Line label="Breaking out">{a.store_breakout.join(" · ")}</Line> : null}
            {a.store_growth?.length ? <Line label="Just changed">{a.store_growth.join(" · ")}</Line> : null}
            {a.store_plan && <Line label="Plan">{a.store_plan}</Line>}
            {a.store_visits ? (
              <Line label="Visits / month">
                {a.store_visits.toLocaleString()}
                {a.store_visits_growth !== null ? <span className="text-muted-foreground"> · {Number(a.store_visits_growth) >= 0 ? "+" : ""}{Math.round(Number(a.store_visits_growth) * 100)}% vs a month ago</span> : <span className="text-muted-foreground"> · growth shows after a month of checks</span>}
              </Line>
            ) : null}
            {a.social_followers_max ? <Line label="Biggest following">{a.social_followers_max.toLocaleString()}</Line> : null}
            {a.store_tags?.length ? <Line label="Store Leads tags">{a.store_tags.join(", ")}</Line> : null}
            {a.store_checked_at ? <Line label="Checked">{day(a.store_checked_at)}</Line> : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
