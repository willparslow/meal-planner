#!/usr/bin/env bash
# One-off setup, run in Google Cloud Shell, so GitHub can send functions/ to Firebase by itself
# (.github/workflows/deploy-functions.yml). Safe to run again.
# It creates one Google service account, gives it only what's needed to deploy functions, and lets
# only this repo's main branch use it. No key is created, so there's nothing to copy or keep safe.
set -uo pipefail
PROJECT=meal-planner-b6ad8
NUMBER=521434486255
REPO_ID=1453952271   # willparslow/meal-planner. The number can't be reused by someone else, a name could
SA="github-deploy@$PROJECT.iam.gserviceaccount.com"
POOL="projects/$NUMBER/locations/global/workloadIdentityPools/github"
stop() { echo; echo "STOPPED: $1"; echo "Take a screenshot of this and the lines above it."; exit 1; }

echo "1 of 4  Checking you're signed in…"
if ! gcloud auth print-access-token >/dev/null 2>&1; then
  echo "You need to sign in. If it asks Y/n, type y. Then open the link, sign in and paste the code here."
  gcloud auth login --no-launch-browser || stop "the sign-in didn't finish"
fi
gcloud config set project "$PROJECT" --quiet 2>/dev/null
[ "$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')" = "$NUMBER" ] || stop "that account can't open the meal planner project"

echo "2 of 4  Switching on what it needs…"
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com \
  cloudresourcemanager.googleapis.com --project="$PROJECT" --quiet || stop "couldn't switch on the Google services"

echo "3 of 4  Creating the deploy account…"
gcloud iam service-accounts describe "$SA" --project="$PROJECT" >/dev/null 2>&1 \
  || gcloud iam service-accounts create github-deploy --display-name="GitHub deploys functions" --project="$PROJECT" --quiet \
  || stop "couldn't create the deploy account"
again() {   # a new account can take a little while to be recognised, so try a few times
  local label=$1 out; shift
  for try in 1 2 3 4 5; do out=$("$@" 2>&1) && { echo "        $label"; return; }; sleep 15; done
  echo "$out"; stop "couldn't add: $label"
}
for role in cloudfunctions.admin run.admin eventarc.admin cloudscheduler.admin serviceusage.serviceUsageAdmin artifactregistry.reader firebase.viewer; do
  again "$role" gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role="roles/$role" --condition=None --quiet --format=none
done
# Functions run as these accounts, so the deploy account has to be allowed to use them
for runner in "$NUMBER-compute@developer.gserviceaccount.com" "$PROJECT@appspot.gserviceaccount.com"; do
  gcloud iam service-accounts describe "$runner" --project="$PROJECT" >/dev/null 2>&1 || continue
  again "use of ${runner%%@*}" gcloud iam service-accounts add-iam-policy-binding "$runner" --member="serviceAccount:$SA" --role=roles/iam.serviceAccountUser --project="$PROJECT" --condition=None --quiet --format=none
done

echo "4 of 4  Letting this repo's main branch use it…"
gcloud iam workload-identity-pools describe github --location=global --project="$PROJECT" >/dev/null 2>&1 \
  || gcloud iam workload-identity-pools create github --location=global --display-name="GitHub" --project="$PROJECT" --quiet \
  || stop "couldn't create the link to GitHub"
gcloud iam workload-identity-pools providers describe meal-planner --workload-identity-pool=github --location=global --project="$PROJECT" >/dev/null 2>&1 \
  || again "link to GitHub" gcloud iam workload-identity-pools providers create-oidc meal-planner --workload-identity-pool=github --location=global --project="$PROJECT" --quiet \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
    --attribute-condition="assertion.repository_id=='$REPO_ID' && assertion.ref=='refs/heads/main'"
again "main branch only" gcloud iam service-accounts add-iam-policy-binding "$SA" --project="$PROJECT" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL/attribute.repository_id/$REPO_ID" --condition=None --quiet --format=none

echo; echo "ALL DONE. Tell Claude it's finished."
