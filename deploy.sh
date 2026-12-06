#!/usr/bin/env bash
# Deploys TradeAI+ PDL-BF to Firebase:
#   - the trading server -> Cloud Run "tradeai-pdlbf" (Mumbai, asia-south1), always on (1 instance)
#   - the mobile app      -> Firebase Hosting site "tradeai-pdlbf" (https://tradeai-pdlbf.web.app), built to call the Cloud Run URL
# Without Cloud Run: ./deploy-hosting.sh publishes only the app; run the server anywhere (README).
# Needs: gcloud and firebase CLIs logged in (gcloud auth login; firebase login), and the Blaze plan on the project.
# The Groww API key / secret and the access code are entered in the app (Settings > Connections).
# Only the new Hosting site is deployed: the TradePlusAI site, Firestore rules and data are not touched.
set -euo pipefail
cd "$(dirname "$0")"

PROJECT="${PROJECT:-tradepulseai-b7687}"
REGION="${REGION:-asia-south1}"
SERVICE="tradeai-pdlbf"           # must match firebase.json
SITE="${SITE:-tradeai-pdlbf}"     # Hosting site id (globally unique; change with SITE=... if taken)

for tool in gcloud firebase npm; do command -v "$tool" >/dev/null || { echo "Missing '$tool' (see README: Hosting on Firebase)."; exit 1; }; done
gcloud config set project "$PROJECT" >/dev/null

echo "==> Enabling Cloud Run, Cloud Build and Artifact Registry"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com

# SETTINGS_KEY encrypts the Groww key / secret entered in the app (Settings > Connections). It must stay
# the same across deploys: reuse the running service's value, or create one on the first deploy.
SETTINGS_KEY="$(gcloud run services describe "$SERVICE" --region "$REGION" --format=json 2>/dev/null \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const e=JSON.parse(s).spec.template.spec.containers[0].env||[];process.stdout.write((e.find(v=>v.name==="SETTINGS_KEY")||{}).value||"")}catch{}})')"
if [ -z "$SETTINGS_KEY" ]; then SETTINGS_KEY="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"; echo "    created SETTINGS_KEY"; fi

echo "==> Deploying the trading server to Cloud Run ($SERVICE, $REGION)"
# One always-on instance: the exit monitor (5 s) and the auto-trader (every minute) run inside it,
# so it must never scale to zero, throttle its CPU between requests or run twice.
gcloud run deploy "$SERVICE" \
  --source . \
  --region "$REGION" \
  --allow-unauthenticated \
  --min-instances 1 --max-instances 1 \
  --no-cpu-throttling \
  --cpu 1 --memory 512Mi \
  --set-env-vars "ENGINE=${ENGINE:-on},SETTINGS_KEY=${SETTINGS_KEY}"

URL_RUN="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"

echo "==> Building the mobile app (server: $URL_RUN)"
npm ci --no-audit --no-fund
VITE_API_URL="$URL_RUN" npm run build

echo "==> Firebase Hosting site $SITE"
firebase hosting:sites:create "$SITE" --project "$PROJECT" 2>/dev/null || echo "    site $SITE exists (or could not be created; see above)"
firebase target:apply hosting app "$SITE" --project "$PROJECT" >/dev/null
firebase deploy --only hosting:app --project "$PROJECT"

echo
echo "Done: https://${SITE}.web.app"
echo "Open it on your phone NOW: the first visitor creates the access code. Then Settings > Connections:"
echo "enter the Groww API key and secret, and 'Add to Home Screen'."
