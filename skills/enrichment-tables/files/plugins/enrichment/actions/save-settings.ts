import { action } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { concurrency } from "../inputs.js";
import { settings } from "../settings-shared.js";
import { ensureSetup, lock } from "../storage.js";
import { setup } from "../tables.js";

export default action(
  { input: settings, concurrency },
  async (settings, { db }) => {
    await lock(db);
    await ensureSetup(db);
    await db.update(setup).set({ settings }).where(eq(setup.id, "default"));
    return settings;
  },
);
