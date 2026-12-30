// Settings for the notification sender. Keep in step with app.config.js.
// Sent to Firebase automatically by GitHub when anything in this folder changes on main.
module.exports = {
  // Must match the Firestore database's location (Firebase console → Firestore Database, shown at the top).
  // europe-west2 = London. If it says eur3 use 'europe-west1'; if it says nam5 use 'us-central1'.
  REGION: 'europe-west2',

  // Where the app lives, so tapping a notification opens it
  APP_URL: 'https://willparslow.github.io/meal-planner/',

  // Same as APP.space and APP.collection
  SPACE: 'shared',
  COLLECTION: 'households',

  // Which kinds of notification this app sends (see notify.js):
  ACTIVITY: true,     // when the plan or shopping list changes
  REMINDERS: true,    // the Sunday 6pm reminder (uses one of the account's 3 free scheduled jobs)
  TIME_ZONE: 'Europe/London',
};
