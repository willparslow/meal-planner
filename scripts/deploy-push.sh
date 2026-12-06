#!/usr/bin/env bash
# Deploys the notification sender (the Cloud Function in /functions).
# Run from Google Cloud Shell, in this repo's folder:  bash scripts/deploy-push.sh
# The Firebase project comes from .firebaserc.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=$(node -e "console.log(JSON.parse(require('fs').readFileSync('.firebaserc', 'utf8')).projects.default)")
if [ "$PROJECT" = "YOUR-FIREBASE-PROJECT-ID" ]; then
  echo "Put your Firebase project ID in .firebaserc first (Firebase console → Project settings)."; exit 1
fi
FB="npx --yes firebase-tools@latest"

echo "Getting things ready (about a minute)…"
npm install --prefix functions --no-audit --no-fund --loglevel=error
npm test --prefix functions

deploy() { $FB deploy --only functions --project "$PROJECT" --force; }

echo "Sending it to Firebase (a few minutes the first time)…"
if ! deploy; then
  echo
  echo "Firebase needs you to sign in. Open the link below, sign in with the same Google account,"
  echo "then copy the code it gives you and paste it here."
  $FB login --no-localhost
  deploy
fi

# Each deploy stores a copy of the program; delete copies over a week old so storage stays in the free allowance
REGION=$(node -e "console.log(require('./functions/config.js').REGION)")
echo "Setting old copies to tidy themselves away…"
$FB functions:artifacts:setpolicy --project "$PROJECT" --location "$REGION" --days 7 --force \
  || echo "(Couldn't set the tidy-up; not a problem, it just means old copies are kept.)"
echo
echo "All done! Turn notifications on in the app: Settings → Notifications."
