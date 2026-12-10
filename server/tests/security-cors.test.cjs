const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedCorsOrigin } = require('../dist/middleware/security');

test('CORS allows app origins, webhooks without origin, and blocks unknown sites', () => {
  const prodEnv = {
    RENDER: 'true',
    MINI_APP_URL: 'https://gulyai.by/app',
    CORS_ALLOWED_ORIGINS: 'https://preview.yesminsk.by'
  };

  assert.equal(isAllowedCorsOrigin(undefined, prodEnv), true);
  assert.equal(isAllowedCorsOrigin('https://yesminsk-app.vercel.app', prodEnv), true);
  assert.equal(isAllowedCorsOrigin('https://gulyai.by', prodEnv), true);
  assert.equal(isAllowedCorsOrigin('https://preview.yesminsk.by', prodEnv), true);
  assert.equal(isAllowedCorsOrigin('http://localhost:5173', prodEnv), false);
  assert.equal(isAllowedCorsOrigin('https://evil.example', prodEnv), false);
  assert.equal(isAllowedCorsOrigin('not-a-url', prodEnv), false);
});

test('CORS allows localhost origins outside Render for local development', () => {
  const devEnv = {};
  assert.equal(isAllowedCorsOrigin('http://localhost:5173', devEnv), true);
  assert.equal(isAllowedCorsOrigin('http://127.0.0.1:4173', devEnv), true);
  assert.equal(isAllowedCorsOrigin('https://evil.example', devEnv), false);
});
