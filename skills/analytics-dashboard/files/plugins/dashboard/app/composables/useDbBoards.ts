import { useGraphed, useNuxtApp } from "#imports";
import { z } from "zod";
import { boardInput, type BoardConfig } from "../../inputs";
import type { DbJson } from "./useDbQuery";
import { setupState } from "../../setup";

const saved = z.object({
  id: z.string(),
  position: z.number(),
  config: boardInput,
});

export function useDbBoards() {
  const client = useGraphed();
  const cache = useNuxtApp().$graphedQueries;
  const refreshBoards = () =>
    cache.invalidateQueries(["dashboard/queries/boards"]);

  async function save(
    config: BoardConfig,
    id?: string,
    key: string = crypto.randomUUID(),
  ) {
    const request: DbJson = { config, ...(id ? { id } : {}) };
    const handle = await client.start("dashboard/actions/save-board", request, {
      idempotencyKey: key,
    });
    const board = saved.parse(await handle.result());
    await Promise.all([
      refreshBoards(),
      cache.invalidateQueries(["dashboard/queries/board"]),
    ]);
    return board;
  }

  async function remove(id: string) {
    await client.call("dashboard/actions/delete-board", { id });
  }

  async function reorder(ids: string[]) {
    await client.call("dashboard/actions/reorder-boards", { ids });
    await refreshBoards();
  }

  async function saveSetup(
    input: z.output<typeof setupState> & { confirmed?: true },
  ) {
    const state = setupState.parse(
      await client.call("dashboard/actions/save-setup", input),
    );
    await cache.invalidateQueries(["dashboard/queries/setup"]);
    return state;
  }

  return { save, remove, reorder, saveSetup, refreshBoards };
}
