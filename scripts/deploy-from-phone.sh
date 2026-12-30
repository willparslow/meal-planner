#!/usr/bin/env bash
# Sets up and sends the Firebase functions from Google Cloud Shell, using Cloud Shell's own sign-in,
# so there's no code to copy between apps. Run:  bash scripts/deploy-from-phone.sh   (safe to run again)
# It gives Google's own service accounts, in this project only, the three standard permissions
# that functions triggered by Firestore need.
set -uo pipefail
cd "$(dirname "$0")/.."
PROJECT=$(node -e "console.log(JSON.parse(require('fs').readFileSync('.firebaserc', 'utf8')).projects.default)")
REGION=$(node -e "console.log(require('./functions/config.js').REGION)")
export GOOGLE_CLOUD_PROJECT="$PROJECT"
stop() { echo; echo "STOPPED: $1"; echo "Take a screenshot of this and the lines above it."; exit 1; }

echo "1 of 4  Choosing the project and switching on what it needs…"
gcloud config set project "$PROJECT" --quiet || stop "couldn't choose the project"
gcloud services enable cloudresourcemanager.googleapis.com cloudfunctions.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com run.googleapis.com eventarc.googleapis.com pubsub.googleapis.com \
  cloudscheduler.googleapis.com --quiet || stop "couldn't switch on the Google services"
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)') && [ -n "$NUMBER" ] || stop "couldn't look up the project"

echo "2 of 4  Adding the permissions…"
for s in pubsub eventarc; do
  gcloud beta services identity create --service="$s.googleapis.com" --project="$PROJECT" --quiet >/dev/null || stop "couldn't set up $s"
done
grant() {   # a new service account can take a little while to be recognised, so try a few times
  local out
  for try in 1 2 3 4; do
    out=$(gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$1" --role="$2" --condition=None --quiet --format=none 2>&1) && { echo "        added $2"; return; }
    sleep 15
  done
  echo "$out"; stop "couldn't add $2"
}
grant "service-$NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com" roles/iam.serviceAccountTokenCreator
grant "$NUMBER-compute@developer.gserviceaccount.com" roles/run.invoker
grant "$NUMBER-compute@developer.gserviceaccount.com" roles/eventarc.eventReceiver

echo "3 of 4  Getting things ready (about two minutes)…"
npm install --prefix functions --no-audit --no-fund --loglevel=error || stop "couldn't get the files ready"
sleep 60   # let the permissions take effect

echo "4 of 4  Sending it to Firebase (a few minutes)…"
FB="npx --yes firebase-tools@latest"
sent=""
for try in 1 2; do
  if $FB deploy --only functions --project "$PROJECT" --force --non-interactive; then sent=yes; break; fi
  [ "$try" = 1 ] && { echo; echo "Not yet. New permissions can take a few minutes, so trying again in two…"; sleep 120; }
done
[ -n "$sent" ] || stop "Firebase didn't accept it"
$FB functions:artifacts:setpolicy --project "$PROJECT" --location "$REGION" --days 7 --force --non-interactive >/dev/null 2>&1 || true
echo; echo "All done! Adding meals from a link is switched on."
