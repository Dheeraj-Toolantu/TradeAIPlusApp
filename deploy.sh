#!/usr/bin/env bash
# Deploys TradeAI+ PDL-BF to Firebase:
#   - the trading server -> Cloud Run "tradeai-pdlbf" (Mumbai, asia-south1), always on (1 instance)
#   - the mobile app      -> Firebase Hosting site "tradeai-pdlbf" (https://tradeai-pdlbf.web.app), /api/** -> Cloud Run
# Needs: gcloud and firebase CLIs logged in (gcloud auth login; firebase login), and the Blaze plan on the project.
# Only the new Hosting site is deployed: the TradePlusAI site, Firestore rules and data are not touched.
set -euo pipefail
cd "$(dirname "$0")"

PROJECT="${PROJECT:-tradepulseai-b7687}"
REGION="${REGION:-asia-south1}"
SERVICE="tradeai-pdlbf"           # must match firebase.json
SITE="${SITE:-tradeai-pdlbf}"     # Hosting site id (globally unique; change with SITE=... if taken)

for tool in gcloud firebase npm; do command -v "$tool" >/dev/null || { echo "Missing '$tool' (see README: Hosting on Firebase)."; exit 1; }; done
gcloud config set project "$PROJECT" >/dev/null

echo "==> Enabling Cloud Run, Cloud Build, Artifact Registry and Secret Manager"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

# Secrets: asked once, stored in Secret Manager (never in the repo or the image).
ensure_secret() {
  local name="$1" prompt="$2" value
  if gcloud secrets describe "$name" >/dev/null 2>&1; then echo "    secret $name exists"; return; fi
  read -r -s -p "$prompt: " value; echo
  [ -n "$value" ] || { echo "A value is required for $name."; exit 1; }
  printf '%s' "$value" | gcloud secrets create "$name" --replication-policy=automatic --data-file=-
}
echo "==> Secrets"
ensure_secret groww-api-key "Groww API key"
ensure_secret groww-api-secret "Groww API secret"
ensure_secret tradeai-access-code "App access code (6+ characters; you type it once on each phone)"

NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
RUNTIME_SA="${NUMBER}-compute@developer.gserviceaccount.com"
for name in groww-api-key groww-api-secret tradeai-access-code; do
  gcloud secrets add-iam-policy-binding "$name" --member="serviceAccount:${RUNTIME_SA}" --role=roles/secretmanager.secretAccessor >/dev/null
done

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
  --set-env-vars "ENGINE=${ENGINE:-on},TZ=Asia/Kolkata" \
  --set-secrets "GROWW_API_KEY=groww-api-key:latest,GROWW_API_SECRET=groww-api-secret:latest,APP_ACCESS_CODE=tradeai-access-code:latest"

echo "==> Building the mobile app"
npm ci --no-audit --no-fund
npm run build

echo "==> Firebase Hosting site $SITE"
firebase hosting:sites:create "$SITE" --project "$PROJECT" 2>/dev/null || echo "    site $SITE exists (or could not be created; see above)"
firebase target:apply hosting app "$SITE" --project "$PROJECT" >/dev/null
firebase deploy --only hosting:app --project "$PROJECT"

echo
echo "Done: https://${SITE}.web.app  (open it on your phone, enter the access code, then 'Add to Home Screen')."
