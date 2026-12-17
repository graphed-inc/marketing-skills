import { action } from "@graphed/cloud-sdk";
import { saveSettingsInput, type WriteContext } from "../inputs.js";
import { loadSetup, lockOutbound, persistSetup } from "../storage.js";

export default action(
  { input: saveSettingsInput },
  async (input, { db, settings }: WriteContext) => {
    await lockOutbound(db);
    const current = await loadSetup(db, settings);
    if (current.step !== "done") throw new Error("Finish setup first.");
    if (
      input.sync &&
      (!current.config.sync || input.model !== current.config.model) &&
      !input.confirmed
    )
      throw new Error("Review and confirm the scheduled AI cost first.");
    return persistSetup(db, current.step, {
      ...current.config,
      sync: input.sync,
      dailyCreditLimit: input.dailyCreditLimit,
      model: input.model,
    });
  },
);
