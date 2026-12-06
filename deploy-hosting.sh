#!/usr/bin/env bash
# Publishes only the mobile app to Firebase Hosting (https://tradeai-pdlbf.web.app). The trading server
# runs elsewhere (your computer + a tunnel, Render, Railway, a VM ...); its address is entered in the app
# the first time, or baked in with:  VITE_API_URL=https://your-server ./deploy-hosting.sh
# Login: `firebase login`, or GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json.
set -euo pipefail
cd "$(dirname "$0")"
PROJECT="${PROJECT:-tradepulseai-b7687}"
SITE="${SITE:-tradeai-pdlbf}"
FIREBASE="${FIREBASE:-npx --yes firebase-tools@latest}"

npm ci --no-audit --no-fund
npm run build
$FIREBASE hosting:sites:create "$SITE" --project "$PROJECT" --non-interactive 2>/dev/null || echo "    site $SITE exists"
$FIREBASE target:apply hosting app "$SITE" --project "$PROJECT" >/dev/null
$FIREBASE deploy --only hosting:app --project "$PROJECT" --non-interactive
echo "Done: https://${SITE}.web.app"
