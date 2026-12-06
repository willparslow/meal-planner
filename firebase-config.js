// Paste your Firebase web app config here (see SETUP.md, step 2).
// While this is null the app runs in demo mode: saved on one phone only, no syncing.
//
// Example:
// export const firebaseConfig = {
//   apiKey: "AIza...",
//   authDomain: "meal-planner-12345.firebaseapp.com",
//   projectId: "meal-planner-12345",
//   storageBucket: "meal-planner-12345.appspot.com",
//   messagingSenderId: "1234567890",
//   appId: "1:1234567890:web:abc123"
// };
export const firebaseConfig = {
  apiKey: "AIzaSyBt3v5ZID9S_FPIQ_wGCu_fY8o696VJg6U",
  authDomain: "meal-planner-b6ad8.firebaseapp.com",
  projectId: "meal-planner-b6ad8",
  storageBucket: "meal-planner-b6ad8.firebasestorage.app",
  messagingSenderId: "521434486255",
  appId: "1:521434486255:web:9f98fc2350f3feb55ad21a"
};

// Push notifications: Firebase console → Project settings → Cloud Messaging → Web Push certificates →
// the "Key pair" (a long string starting with B). Leave as null to keep notifications switched off.
export const vapidKey = 'BGSPn1zq5Bh6YT7LAS-CQoL7YTJQ_XfpeKaaPn2KuIGOptmjzrQSFx_mvVDcARfQ6byrC43oAik0NXcmZ2zaSkM';

// Firebase library version loaded from Google's CDN (cached for offline use by sw.js).
// Change it here only: the service worker reads it from this file.
export const FIREBASE_VERSION = '10.14.1';
