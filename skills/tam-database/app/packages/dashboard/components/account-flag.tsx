import { REP_FLAG_LABEL, NOT_NOW_DAYS, type RepFlag } from "@app/core/tam/flags";

import { clearFlagAction, setFlagAction } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type FlagRow = { id: string; rep_flag: string | null; rep_flag_at: Date | null; rep_flag_by: string | null; rep_flag_note: string | null };

const day = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");

/** Bad fit / Wrong data / Not now (flags.ts). Server forms only. */
export function AccountFlag({ a }: { a: FlagRow }) {
  const flag = a.rep_flag as RepFlag | null;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Flag</CardTitle>
        {!flag && <CardDescription>Bad fit hides it everywhere. Not now hides it from Top for {NOT_NOW_DAYS} days.</CardDescription>}
      </CardHeader>
      <CardContent>
        {flag ? (
          <form action={clearFlagAction} className="flex flex-col gap-2">
            <input type="hidden" name="account_id" value={a.id} />
            <div>
              <Badge variant={flag === "bad_fit" ? "destructive" : "warning"}>{REP_FLAG_LABEL[flag] ?? flag}</Badge>
              <span className="ml-2 text-xs text-muted-foreground">{[a.rep_flag_by, day(a.rep_flag_at)].filter(Boolean).join(" · ")}</span>
            </div>
            {a.rep_flag_note && <p className="text-sm">{a.rep_flag_note}</p>}
            <Button type="submit" variant="outline" size="sm" className="w-fit">Undo</Button>
          </form>
        ) : (
          <form action={setFlagAction} className="flex flex-col gap-2">
            <input type="hidden" name="account_id" value={a.id} />
            <Input name="note" maxLength={300} placeholder="What's wrong? (optional)" />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" name="flag" value="bad_fit" variant="outline" size="sm">Bad fit</Button>
              <Button type="submit" name="flag" value="wrong_data" variant="outline" size="sm">Wrong data</Button>
              <Button type="submit" name="flag" value="not_now" variant="outline" size="sm">Not now</Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
