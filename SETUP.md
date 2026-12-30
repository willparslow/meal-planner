# Meal Planner: setup guide

About 20 minutes, all free. You only do this once.

The app comes in two parts:
- **The app itself**: these files, hosted on GitHub Pages.
- **Your shared data**: stored in Firebase (Google). It syncs between both phones and keeps a copy on each phone, so it works with no signal.

Until step 3 is done, the app runs in **local mode**: everything works, but it only saves on one phone. (Add `?local` to the address to try it any time, and `&as=someone@test` in a second tab to pretend to be someone else.)

---

## 1. Create the Firebase project (about 8 min)

1. Go to <https://console.firebase.google.com> and sign in with your Google account.
2. **Create a project.** Call it something like `meal-planner`. You can switch off Google Analytics.
3. **Turn on sign-in:** go to *Build → Authentication → Get started → Sign-in method*, choose **Email/Password**, switch it on and save. Then *Add new provider → Google*, switch it on, pick your support email and save. Email/password stays as a backup in case Google sign-in misbehaves inside the home-screen app.
4. **Create the database:** go to *Build → Firestore Database → Create database*.
   - Location: choose **europe-west2 (London)**.
   - Start in **production mode**.
5. **Lock it down:** in Firestore, open the **Rules** tab. Paste in the contents of `firestore.rules`, fill in `ADMIN_EMAIL` (your email, lower case, keep the quotes), then click **Publish**. Keep the Prep Pal section at the bottom: Prep Pal uses this Firebase project too.

## 2. Get the app's Firebase config (about 2 min)

1. In Firebase, go to *Project settings* (the cog icon) → *Your apps* and click the **</>** (Web) icon.
2. Name it `meal-planner`. You **don't** need Firebase Hosting, so leave that unticked.
3. Firebase will show a `firebaseConfig = { ... }` block. Copy it into `firebase-config.js`, in place of `null`:

```js
export const firebaseConfig = {
  apiKey: "…",
  authDomain: "…",
  projectId: "…",
  storageBucket: "…",
  messagingSenderId: "…",
  appId: "…"
};
```

These values are safe to put on a public website. What keeps your data private is the security rules from step 1.5.

## 3. Put it on GitHub Pages (about 5 min)

1. On GitHub, create a new repository, e.g. `meal-planner`. It can be public or private (Pages on a private repo needs a paid plan, so public is simplest).
2. Upload **all the files in this folder**, including the `icons` folder, to the repo's main branch.
3. Go to *Settings → Pages*. Under *Source*, choose **Deploy from a branch**, pick **main** and **/ (root)**, then click Save.
4. After about a minute the app will be at `https://YOUR-USERNAME.github.io/meal-planner/`.
5. Back in Firebase, go to *Authentication → Settings → Authorised domains* and add `YOUR-USERNAME.github.io`.

## 4. Set up each phone (about 2 min each)

1. Open the link on the phone **while you have signal**.
2. The first time, tap **"First time? Create an account"** and use one of the two emails you put in the rules.
3. Each family has its own private **family space**. New families need an invite code from the admin (Meals → Settings → Admin); partners are invited by email from Meals → Settings → Your family, then tap **Copy message** and send it to them.
4. **Add it to the home screen:**
   - **iPhone (Safari):** tap Share → *Add to Home Screen*.
   - **Android (Chrome):** tap ⋮ → *Install app* (or *Add to Home screen*).
5. Open it once from the home screen icon. That's it: from now on it opens and works with no signal.

---

## How you'll use it

- **Plan:** choose a meal for each day of each week. "Every day" is for things like Breakfast.
- **Meals:** tick which ingredients each meal uses. Search, or type a new ingredient to add it. *Ingredients* lets you rename things and move them between aisles. *Aisles & settings* lets you reorder aisles to match how you walk round the shop.
- **Stock:** for the week you're shopping for, tap anything that's already in the cupboard.
- **Shop:** shows everything you need that isn't in the cupboard, grouped by aisle. Tap to tick items off, and add one-off extras at the top. **Finish shop** clears everything and moves on to the next week.

### No signal?
Everything still works: ticks, the stock check and edits are saved on the phone. The badge at the top shows **Offline · saved on phone**. When signal comes back, changes sync automatically and the badge shows **Synced ✓**. If you're both shopping and ticking at the same time, it just merges: ticking different items never clashes.

### Updating the app later
If you (or I) change any app files, upload them to GitHub, and also change `VERSION` at the top of `sw.js` (e.g. `v1` → `v2`). Phones pick up the new version the next time the app is opened with signal, and use it from the following open.

### Backups
*Meals → Aisles & settings → Download a backup* saves everything as a file.

## Notifications (optional, about 20 minutes once)

Meal Planner can notify everyone else when the plan changes or something's added to the shopping list, and send a Sunday 6pm reminder about next week's shop. Each person chooses which they want in Meals → Settings → Notifications.

This needs a small program (a Cloud Function) in Firebase, which needs the pay-as-you-go **Blaze** plan. At family-sized use it stays inside the free allowance; set a budget alert (for example £1) to be sure.

1. In Firebase, upgrade the project to **Blaze** (bottom left of the console) and set a budget alert.
2. Check the database's location (Firestore Database, shown at the top). If it isn't `europe-west2`, change `REGION` in `functions/config.js` (`eur3` → `europe-west1`, `nam5` → `us-central1`).
3. **Project settings → Cloud Messaging → Web Push certificates → Generate key pair.** Put the key (it starts with B) into `vapidKey` in `firebase-config.js`, and bump `VERSION` in `sw.js`.
4. Open [shell.cloud.google.com](https://shell.cloud.google.com) and type:
   ```
   git clone https://github.com/willparslow/meal-planner mpd
   bash mpd/scripts/deploy-push.sh
   ```
   If it asks you to sign in, follow the link and paste the code back.
5. On each phone: Meals → Settings → **Notifications** → **Turn on notifications** (iPhone: from the home-screen app).

## Adding meals from a recipe link

This uses a second small function, `readRecipe` (`functions/extra.js` and `functions/recipe.js`), deployed by the same script as notifications. In [shell.cloud.google.com](https://shell.cloud.google.com):

```
cd ~ && rm -rf mpd && git clone https://github.com/willparslow/meal-planner mpd && bash mpd/scripts/deploy-push.sh
```

If that asks for a sign-in code, or stops on permissions, use `bash ~/mpd/scripts/deploy-from-phone.sh` instead. It uses Cloud Shell's own sign-in, so it works from a phone.

**Automatic from GitHub:** run `scripts/setup-auto-deploy.sh` once in Cloud Shell. After that, `.github/workflows/deploy-functions.yml` sends `functions/` to Firebase whenever it changes on `main`, and Cloud Shell isn't needed. The steps above are the manual way.

Without that, run the script again only when something in `functions/` changes. How ingredients are matched lives in `ingredients.js`, which is part of the app, so changes there don't need a deploy. Tests: `node --test tests/*.mjs` and `cd functions && npm test`.

For sites that block the link reader, a recipe saved as a PDF can be chosen instead. `recipe-pdf.js` reads it on the phone with Mozilla's PDF.js (`vendor/pdfjs`, version 4.10.38, Apache licence), so nothing is uploaded and no deploy is needed.
