import { action } from "@graphed/cloud-sdk";
import { sql } from "drizzle-orm";
import type { WriteContext } from "../inputs.js";
import { setupTransition, setupUpdate } from "../setup.js";
import { readSetup } from "../storage.js";
import { setup } from "../tables.js";

export default action(
  { input: setupUpdate },
  (input, { db, settings }: WriteContext) =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('dashboard.setup'))`,
      );
      const current = await readSetup(tx, settings.defaultRange);
      const state = setupTransition(current, input, settings.suggestions);
      await tx
        .insert(setup)
        .values({ id: "workspace", state })
        .onConflictDoUpdate({
          target: setup.id,
          set: { state, updatedAt: sql`now()` },
        });
      return { ...state, suggestionsEnabled: settings.suggestions };
    }),
);
