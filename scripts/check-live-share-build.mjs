/** Validate the actual Pages artifact, never runtime state or production accounts.
 * The enabled build uses the exact bundled recipient entry injected into the
 * first inline script. Both builds must preserve the fail-closed early scrub. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const PRODUCTION_API = 'https://api.typebridge.net/api/v1';
// This is the public Clerk publishable key already used by the Pages build,
// not an authentication secret. Never print supplied configuration values.
const PRODUCTION_SIGN_IN = 'clerk:pk_live_Y2xlcmsudHlwZWJyaWRnZS5uZXQk';

export function verifyProductionBuildConfig(env, enabled) {
  assert(env.VITE_ACCOUNT_API === PRODUCTION_API, 'Incorrect production account API configuration');
  assert(env.VITE_ACCOUNT_SIGN_IN === PRODUCTION_SIGN_IN, 'Incorrect production Clerk sign-in configuration');
  assert(env.VITE_LIVE_SHARE === (enabled ? '1' : '0'), 'Incorrect Live Share build mode configuration');
}

function fixtureMarkers(source, isHtml) {
  return source.includes('preview@example.invalid') ||
    source.includes('/__live-preview/token') ||
    /test:https?:\/\//.test(source) ||
    // The real account bundle may contain the dormant testKnob reader.
    // Reject injected fixture data (a property assignment or object entry),
    // not the mere existence of the generic provider implementation.
    (isHtml ? source.includes('__typebridgeTestClerk') :
      /(?:__typebridgeTestClerk|["']__typebridgeTestClerk["']\]?)[\s]*[=:]/.test(source));
}

export function verifyLiveShareBuild(html, assets, enabled, additionalHtml = {}, additionalJs = {}) {
  const first = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/i.exec(html);
  assert(first && !/\b(?:src|type)\s*=/i.test(first[1]), 'First script must be the classic inline scrub');
  const code = first[2];
  const scrub = code.indexOf('window.history.replaceState(');
  const invoke = code.indexOf('localRecipientLaunch({ pathname, search, hash });');
  assert(scrub >= 0 && invoke > scrub, 'Live capability must be scrubbed before launch');
  assert(code.includes('window.location.hash') && code.includes('root.dataset.liveBoot = "scrub_failed"'),
    'Live scrub must fail closed');
  for (const source of [html, ...Object.values(additionalHtml)]) {
    assert(!fixtureMarkers(source, true), 'Local preview fixture included in production HTML');
  }
  for (const source of [...Object.values(assets), ...Object.values(additionalJs)]) {
    assert(!fixtureMarkers(source, false), 'Local preview fixture included in production asset');
  }
  const disabled = code.includes('const localRecipientLaunch = null;');
  if (!enabled) {
    assert(disabled, 'Default Pages build must disable Live Share');
    return;
  }
  assert(!disabled, 'Enabled build still has the disabled recipient gate');
  assert(code.includes('const localRecipientLaunch = (captured) => {'), 'Missing enabled local recipient closure');
  const launcher = /void import\("(\/assets\/[A-Za-z0-9_-]+\.js)"\)\s*\.then\(module => module\.launchLiveRecipient\(captured\)\)/.exec(code);
  assert(launcher, 'Missing exact bundled recipient launcher in first script');
  const source = assets[launcher[1].slice('/assets/'.length)];
  assert(typeof source === 'string' && /(?:\bexport\s+(?:async\s+)?function\s+launchLiveRecipient\b|\bexport\s*\{[^}]*\blaunchLiveRecipient\s*(?:,|}))/.test(source),
    'Bundled recipient entry is missing or does not export launchLiveRecipient');
  assert(Object.values(assets).some(text => text.includes(PRODUCTION_API)),
    'Enabled production build lacks the pinned account API');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, arg = 'dist'] = process.argv.slice(2);
  if (command === 'config') {
    assert(arg === 'enabled' || arg === 'disabled', 'Expected enabled or disabled build config');
    verifyProductionBuildConfig(process.env, arg === 'enabled');
  } else {
    assert(command === 'enabled' || command === 'disabled', 'Expected enabled or disabled');
    const directory = arg;
    const paths = readdirSync(directory, { recursive: true });
    const read = (path) => readFileSync(join(directory, path), 'utf8');
    const jsPaths = paths.filter(path => /\.(?:m?js)$/.test(path));
    const assets = Object.fromEntries(jsPaths.filter(path => path.startsWith('assets/'))
      .map(path => [path.slice('assets/'.length), read(path)]));
    const additionalJs = Object.fromEntries(jsPaths.filter(path => !path.startsWith('assets/'))
      .map(path => [path, read(path)]));
    const additionalHtml = Object.fromEntries(paths.filter(path => path !== 'editor.html' && path.endsWith('.html'))
      .map(path => [path, read(path)]));
    verifyLiveShareBuild(read('editor.html'), assets, command === 'enabled', additionalHtml, additionalJs);
  }
}
