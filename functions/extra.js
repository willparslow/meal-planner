// Meal Planner's own extra functions, picked up by index.js.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { logger } = require('firebase-functions/v2');
const { fetchPage, readRecipe } = require('./recipe');

// The app sends a recipe link and gets back the recipe's name and ingredient lines. Nothing is saved here.
exports.readRecipe = onCall({ timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 }, async (req) => {
  if (!req.auth?.token?.email_verified) throw new HttpsError('unauthenticated', 'sign-in');
  const link = String(req.data?.url || '').slice(0, 2000);
  try {
    const { html, url } = await fetchPage(link);
    return { url, ...readRecipe(html) };
  } catch (e) {
    if (!e.recipeCode) logger.error('readRecipe', e);
    throw new HttpsError('failed-precondition', e.recipeCode || 'no-answer');
  }
});
