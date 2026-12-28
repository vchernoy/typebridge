import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { test } from 'node:test';
import { verifyLiveShareBuild, verifyProductionBuildConfig } from './check-live-share-build.mjs';

const original = readFileSync(new URL('../editor.html', import.meta.url), 'utf8');
const enabled = original.replace('const localRecipientLaunch = null;', `const localRecipientLaunch = (captured) => {
  const launch = () => {
    void import("/assets/liveShare-fixture.js")
      .then(module => module.launchLiveRecipient(captured));
  };
};`);
const assets = {
  'liveShare-fixture.js': 'const a = () => {}; export { a as launchLiveRecipient };',
  'account.js': 'const accountApi = "https://api.typebridge.net/api/v1";',
};

test('both modes select the intended first-script gate', () => {
  verifyLiveShareBuild(original, assets, false);
  verifyLiveShareBuild(enabled, assets, true);
  assert.throws(() => verifyLiveShareBuild(original, assets, true), /disabled recipient gate/);
  assert.throws(() => verifyLiveShareBuild(enabled, assets, false), /must disable/);
});
test('reject a missing or non-bundled launcher and wrong API', () => {
  assert.throws(() => verifyLiveShareBuild(enabled, { 'account.js': assets['account.js'] }, true), /entry is missing/);
  assert.throws(() => verifyLiveShareBuild(enabled.replace('/assets/liveShare-fixture.js', '/src/view/live-production-entry.ts'), assets, true), /bundled recipient launcher/);
  assert.throws(() => verifyLiveShareBuild(enabled, { ...assets, 'liveShare-fixture.js': 'export { a as other };' }, true), /does not export/);
  assert.throws(() => verifyLiveShareBuild(enabled, { ...assets, 'account.js': 'const accountApi = "https://example.invalid";' }, true), /pinned account API/);
});
test('reject earlier scripts, missing scrub, and synthetic fixture in either artifact', () => {
  for (const [html, mode] of [[original, false], [enabled, true]]) {
    assert.throws(() => verifyLiveShareBuild(html.replace('<head>', '<head><script type="module" src="/early.js"></script>'), assets, mode), /First script/);
    assert.throws(() => verifyLiveShareBuild(html.replace('window.history.replaceState(', 'noop('), assets, mode), /scrubbed before launch/);
    assert.throws(() => verifyLiveShareBuild(html, { ...assets, 'fake.js': 'preview@example.invalid' }, mode), /Local preview fixture/);
    assert.throws(() => verifyLiveShareBuild(html, { ...assets, 'fake.js': '/__live-preview/token' }, mode), /Local preview fixture/);
  }
});

test('verify configured API and real Clerk before either build, not bundled literals', () => {
  const config = {
    VITE_ACCOUNT_API: 'https://api.typebridge.net/api/v1',
    VITE_ACCOUNT_SIGN_IN: 'clerk:pk_live_Y2xlcmsudHlwZWJyaWRnZS5uZXQk',
  };
  for (const mode of [false, true]) {
    const env = { ...config, VITE_LIVE_SHARE: mode ? '1' : '0' };
    verifyProductionBuildConfig(env, mode);
    // The canonical API remains present in the artifact, e.g. LIVE_API_BASE.
    // That is not evidence that VITE_ACCOUNT_API is actually configured correctly.
    verifyLiveShareBuild(mode ? enabled : original, assets, mode);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_ACCOUNT_API: 'https://example.invalid/api/v1' }, mode), /account API configuration/);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_ACCOUNT_API: undefined }, mode), /account API configuration/);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_ACCOUNT_SIGN_IN: 'test:https://example.invalid/token' }, mode), /Clerk sign-in configuration/);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_ACCOUNT_SIGN_IN: 'clerk:pk_test_e2e' }, mode), /Clerk sign-in configuration/);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_ACCOUNT_SIGN_IN: 'clerk:pk_live_wrong' }, mode), /Clerk sign-in configuration/);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_ACCOUNT_SIGN_IN: undefined }, mode), /Clerk sign-in configuration/);
    assert.throws(() => verifyProductionBuildConfig({ ...env, VITE_LIVE_SHARE: mode ? '0' : '1' }, mode), /build mode configuration/);
  }
});

test('reject injected HTML and configured test provider in every shipped script', () => {
  const htmlFixture = '<script>window.__typebridgeTestClerk={email:"someone@example.com",code:"424242"};</script>';
  const testConfig = 'const provider = "test:https://example.invalid/token";';
  const dormantReader = "testKnob('__typebridgeTestClerk'); if (spec.startsWith('test:')) {}";
  for (const [html, mode] of [[original, false], [enabled, true]]) {
    verifyLiveShareBuild(html, { ...assets, 'provider.js': dormantReader }, mode);
    assert.throws(() => verifyLiveShareBuild(html.replace('</head>', htmlFixture + '</head>'), assets, mode), /production HTML/);
    assert.throws(() => verifyLiveShareBuild(html, assets, mode, { 'other.html': htmlFixture }), /production HTML/);
    assert.throws(() => verifyLiveShareBuild(html, { ...assets, 'provider.js': testConfig }, mode), /production asset/);
    assert.throws(() => verifyLiveShareBuild(html, { ...assets, 'provider.js': 'window.__typebridgeTestClerk={email:"test@example.com"};' }, mode), /production asset/);
    assert.throws(() => verifyLiveShareBuild(html, assets, mode, {}, { 'extra.js': testConfig }), /production asset/);
    assert.throws(() => verifyLiveShareBuild(html, assets, mode, { 'other.html': '<script>' + testConfig + '</script>' }), /production HTML/);
  }
});
