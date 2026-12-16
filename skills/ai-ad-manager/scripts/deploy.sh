#!/usr/bin/env bash
# Copy the AI Ad Manager app into a project folder and deploy it to Graphed Cloud.
#
#   deploy.sh --account <act_…> [--slug ai-ad-manager] [--name "AI Ad Manager"] [--dir apps/<slug>] [--dry-run]
#
# First run: copies the app and the config templates in clients/, then stops until the config is filled.
# Later runs: re-copy the code from the skill's app/ folder and keep the folder's clients/ (your config),
# graphed.yaml (your manifest), .graphed.json (account link) and .git. The Postgres data lives in the cloud and is never touched.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HERE/../app"
SLUG="ai-ad-manager"; NAME="AI Ad Manager"; DIR=""; ACCOUNT=""; DRY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --account) ACCOUNT="$2"; shift 2 ;;
    --slug) SLUG="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --dry-run) DRY="--dry-run"; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

[[ "$SLUG" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "slug must be lowercase letters, digits and dashes" >&2; exit 2; }
[[ "$NAME" =~ ^[A-Za-z0-9][A-Za-z0-9\ ._\&-]{0,60}$ ]] || { echo "name: letters, digits, spaces and . _ & - only" >&2; exit 2; }
DIR="${DIR:-apps/$SLUG}"
if [[ -z "$ACCOUNT" && -f "$DIR/.graphed.json" ]]; then
  ACCOUNT="$(node -e 'console.log(require(process.argv[1]).account_id||"")' "$(cd "$DIR" && pwd)/.graphed.json")"
fi
[[ -n "$ACCOUNT" ]] || { echo "pass --account <act_…> (see: graphed --format json accounts list)" >&2; exit 2; }

mkdir -p "$DIR"
FIRST_RUN=""; [[ -f "$DIR/graphed.yaml" ]] || FIRST_RUN=1
# Code: everything except your config, your manifest, the account link, git, installed packages and build output.
rsync -a --delete --exclude node_modules --exclude .git --exclude .graphed.json --exclude clients --exclude graphed.yaml --exclude graphed.yaml.new \
  --exclude .env --exclude ".env.*" "$APP/" "$DIR/"
# Config: copy a template only where the folder has no file yet, so a re-run never overwrites your values.
rsync -a --ignore-existing "$APP/clients/" "$DIR/clients/"
# Manifest: yours after the first run (secret names, jobs you turned on). A newer template lands next to it.
if [[ -n "$FIRST_RUN" ]]; then
  cp "$APP/graphed.yaml" "$DIR/graphed.yaml"
  node -e 'const fs=require("fs");const [f,slug,name]=process.argv.slice(1);fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace(/^slug: .*$/m,`slug: ${slug}`).replace(/^name: .*$/m,`name: ${name}`))' "$DIR/graphed.yaml" "$SLUG" "$NAME"
  rm -f "$DIR/graphed.yaml.new"
elif ! cmp -s <(sed -e '/^slug: /d' -e '/^name: /d' "$APP/graphed.yaml") <(sed -e '/^slug: /d' -e '/^name: /d' "$DIR/graphed.yaml"); then
  cp "$APP/graphed.yaml" "$DIR/graphed.yaml.new"
  echo "Kept your $DIR/graphed.yaml. The skill's template differs: compare it with $DIR/graphed.yaml.new and copy over what you need."
else
  rm -f "$DIR/graphed.yaml.new"
fi

# Stop until the config is filled (see SKILL.md, Default run).
if ! (cd "$DIR" && node -e 'const c=require("./clients/sources.json");const w=c.warehouse||{};const miss=[];if(!(c.brand&&c.brand.name))miss.push("clients/sources.json brand.name");if(!(c.brand&&c.brand.site))miss.push("clients/sources.json brand.site");if(!w.meta&&!w.google_ads)miss.push("clients/sources.json warehouse.meta or warehouse.google_ads");if(w.meta&&!(c.meta&&c.meta.conversion_action))miss.push("clients/sources.json meta.conversion_action");if(miss.length){console.error("Not filled yet:\n  "+miss.join("\n  "));process.exit(1)}'); then
  echo
  echo "Copied the app to $DIR. Fill the config files named above (SKILL.md, Default run), then run deploy.sh again."
  exit 3
fi

(cd "$DIR" && npm install --silent --no-audit --no-fund >/dev/null && npm run typecheck >/dev/null && npm run test:google-ads >/dev/null && npm run test:app >/dev/null)

graphed deploy --file "$DIR/graphed.yaml" --account "$ACCOUNT" $DRY
[[ -n "$DRY" ]] && exit 0

echo
graphed --format json services list --project "$SLUG" --account "$ACCOUNT" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const a=j.services||j;for(const x of (Array.isArray(a)?a:[])) console.log(`${x.name||x.slug||"web"}: ${x.url||x.public_url||JSON.stringify(x)}`)})'
