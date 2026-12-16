// Local Postgres for development without Docker.
// Starts a real Postgres 17 from the embedded-postgres npm binaries on :5432,
// data in ~/.local/share/tam-database-pgdata. Matches .env's DATABASE_URL. Ctrl-C stops it.
import EmbeddedPostgres from "embedded-postgres";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Data lives OUTSIDE the repo so `graphed deploy` can never upload it.
const DATA_DIR = join(homedir(), ".local/share/tam-database-pgdata");

const pg = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: "postgres",
  password: "postgres",
  port: 5432,
  persistent: true,
});

const fresh = !existsSync(join(DATA_DIR, "PG_VERSION"));
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase("app");
console.log("local postgres ready on :5432 (db app)");
const stop = async () => { await pg.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
