# Working on an app built from the app template

These apps are plain ES modules served as static files from GitHub Pages. No build step, no npm in the app itself, no frameworks. Keep it that way.

## Where things go

- App-specific code goes in `app.js`, `styles.css`, `app.config.js`, and (for notifications) `functions/notify.js` and `functions/config.js`. Extra data files (like Prep Pal's `recipes.js`) are fine: import them from `app.js` and add them to `APP_FILES` in `sw.js`.
- **Don't edit `core/` in an app.** It is identical in every app. If shared behaviour needs to change, change it in the template repo and copy `core/` out to the apps. If an app truly needs something core doesn't offer, add a hook to `startApp()` in the template rather than forking the file.
- Bump `VERSION` in `sw.js` on every change that will be published, or phones keep the old files.

## Data rules

- One Firestore document per space. Read it from `ctx.S`; change it only with `update()` from `core/framework.js`.
- Updates are small dotted-path field changes. Never write the whole document, and never `JSON.stringify` the state into one field: that loses changes made on two phones at once.
- Store collections as maps keyed by id (`items: { abc: {...} }`), not arrays, so each can change independently. Use `DEL` to remove a field and `INC(n)` for counters.
- Keep per-phone UI state (current tab, toggles) in `ls` from `core/util.js`, which prefixes keys with `APP.prefix`.
- Record who did things with `ctx.me.key`, so notifications can skip the person who made the change.
- Add new fields in `normalize()` with defaults, so older documents keep working.

## Screens

- Views and sheets return HTML strings. Escape every bit of user data with `esc()`.
- Buttons and forms use `data-action="name"`; handlers live in the `actions` object passed to `startApp()`. Forms get their values as the third argument.
- Use the existing classes in `core/base.css` (`card`, `row`, `btn primary|secondary|ghost|danger`, `field`, `sec`, `hint`) before adding new ones. Theme with the CSS variables in `styles.css`.
- Writing style in the app: plain, friendly British English, short sentences, no jargon ("No signal" not "Network error").

## Security rules

- The rules in `rules/` must match `app.config.js` (`space`, `joining`, `collection`). If the app adds a collection, add its rules under "YOUR APP'S EXTRA COLLECTIONS".
- The repo is public. Keep `ADMIN_EMAIL` as a placeholder in the repo copy.

## Checking your work

- Local mode: serve the folder (`python3 -m http.server`) and open `http://localhost:8000/?local`. Use a second tab with `?local&as=sam@test` to test sharing.
- Notifications: `cd functions && npm test`. Add a test to `notify.test.js` for every notification you add.
