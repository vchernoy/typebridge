import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { test } from 'node:test';
import { verifyLiveShareBuild } from './check-live-share-build.mjs';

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
