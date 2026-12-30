// The switches for Meal Planner. core/ reads these; see the app template's README.
export const APP = {
  name: 'Meal Planner',
  shortName: 'Meals',
  prefix: 'mp',                 // keeps the keys the phone already has (mp.tab, mp.hideGot)
  adminName: 'Will',
  codeWords: ['PLUM', 'FIG', 'PEAR', 'LIME', 'KIWI', 'MINT', 'SAGE', 'BEAN', 'CORN', 'LEEK', 'PEA', 'OAT', 'RYE', 'NUT', 'BAY', 'DILL', 'KALE', 'YAM', 'DATE', 'CHIVE'],

  space: 'shared',
  spaceWord: 'family',
  spaceWordPlural: 'families',
  joining: 'admin-codes',
  signIn: ['google', 'email'],
  collection: 'households',     // where the families already live in Firestore

  // Settings live inside the Meals tab (Meals · Ingredients · Settings), so there's no Settings tab here
  tabs: [
    { id: 'plan', label: 'Plan', icon: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>' },
    { id: 'meals', label: 'Meals', icon: '<svg viewBox="0 0 24 24"><path d="M4 11h16v2a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7z"/><path d="M2.5 11h19M9 7c0-1.5 1-1.5 1-3M14 7c0-1.5 1-1.5 1-3"/></svg>' },
    { id: 'home', label: 'Household', icon: '<svg viewBox="0 0 24 24"><path d="M9.5 9h5a2.5 2.5 0 0 1 2.5 2.5V19a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-7.5A2.5 2.5 0 0 1 9.5 9z"/><path d="M10 9V5.5h4V9M10 5.5V3h5.5l2 2.5M7 14h10"/></svg>' },
    { id: 'stock', label: 'Stock', icon: '<svg viewBox="0 0 24 24"><rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9 4.5V3h6v1.5M8.5 12l2.2 2.2L15.5 9.5"/></svg>' },
    { id: 'shop', label: 'Shop', icon: '<svg viewBox="0 0 24 24"><path d="M3 9h18l-2 10.5a2 2 0 0 1-2 1.5H7a2 2 0 0 1-2-1.5z"/><path d="M8 9l3-5M16 9l-3-5M9 13v4M15 13v4M12 13v4"/></svg>' },
  ],

  // Notifications. They appear in Settings once vapidKey is set in firebase-config.js
  // and the sender in /functions is deployed (SETUP.md, "Notifications").
  push: {
    enabled: true,
    topics: {
      plan: { label: 'Someone changes the meal plan', hint: 'A day’s meal changed, or the next week started', on: true },
      shop: { label: 'Someone adds to the shopping list', hint: 'Extras added on the Shop tab', on: true },
      reminders: { label: 'Sunday reminder', hint: 'At 6pm: what’s next week’s shop', on: true },
    },
  },
};
