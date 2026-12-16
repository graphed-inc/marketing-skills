import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { destroyDb, getDb } from "@app/core";
import { importFile, sha256File, type ImportProfile } from "@app/core/tam/importer";
import { downloadFile, storageConfigured, storageExists, uploadFile } from "@app/core/storage";

// Import a TAM / list export into the shared account database.
//
//   npm run import -- --file ~/Downloads/tam.csv [--as-of 2026-10-28] [--profile tam_sheet]
//   npm run import -- --storage-key imports/<sha>/tam.csv      (cloud: file already in project storage)
//   flags: --reprocess (re-run an already-imported file), --resume (continue a crashed import),
//          --source <name> (default tam_sheet), --no-upload (skip keeping the original in storage)
const { values } = parseArgs({
  options: {
    file: { type: "string" },
    "storage-key": { type: "string" },
    profile: { type: "string", default: "tam_sheet" },
    "as-of": { type: "string" },
    source: { type: "string" },
    reprocess: { type: "boolean", default: false },
    resume: { type: "boolean", default: false },
    "no-upload": { type: "boolean", default: false },
  },
});

async function main(): Promise<void> {
  let filePath = values.file;
  let storageKey = values["storage-key"] ?? null;
  let fileName = filePath ? basename(filePath) : undefined;
  if (!filePath && storageKey) {
    fileName = basename(storageKey);
    filePath = join(mkdtempSync(join(tmpdir(), "tam-import-")), fileName);
    await downloadFile(storageKey, filePath);
    console.log(`Downloaded ${storageKey} from project storage.`);
  }
  if (!filePath) throw new Error("Pass --file <path> or --storage-key <key>.");

  if (!storageKey && !values["no-upload"]) {
    if (storageConfigured()) {
      const sha = await sha256File(filePath);
      storageKey = `imports/${sha}/${basename(filePath)}`;
      if (!(await storageExists(storageKey))) await uploadFile(filePath, storageKey);
      console.log(`Original kept in private project storage: ${storageKey}`);
    } else {
      console.log("Project storage not configured here (local run) — original file not uploaded.");
    }
  }

  const result = await importFile(getDb(), {
    filePath,
    fileName,
    storageKey,
    profile: values.profile as ImportProfile,
    asOf: values["as-of"],
    sourceName: values.source,
    reprocess: values.reprocess,
    resume: values.resume,
    log: (m) => console.log(m),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === "completed" && !result.reconciled) {
    console.error("RECONCILIATION FAILED — row results do not add up to rows read.");
    process.exitCode = 2;
  }
  await destroyDb();
}

main().catch(async (error) => {
  console.error(error);
  await destroyDb();
  process.exit(1);
});
