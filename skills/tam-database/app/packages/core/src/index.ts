// Public surface of @app/core. Jobs and dashboard import from here (or from
// subpaths like @app/core/db/types for types only).
export { coreEnv, envSlice, loadLocalEnv, projectRoot } from "./config";
export { destroyDb, getDb, getTeamDb, teamWrite } from "./db/index";
export type { Database } from "./db/types";
