/** Validate the actual Pages artifact, never runtime state or production accounts.
 * The enabled build uses the exact bundled recipient entry injected into the
 * first inline script. Both builds must preserve the fail-closed early scrub. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export function verifyLiveShareBuild(html, assets, enabled) {
  const first = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/i.exec(html);
  assert(first && !/\b(?:src|type)\s*=/i.test(first[1]), 'First script must be the classic inline scrub');
  const code = first[2];
  const scrub = code.indexOf('window.history.replaceState(');
  const invoke = code.indexOf('localRecipientLaunch({ pathname, search, hash });');
  assert(scrub >= 0 && invoke > scrub, 'Live capability must be scrubbed before launch');
  assert(code.includes('window.location.hash') && code.includes('root.dataset.liveBoot = "scrub_failed"'),
    'Live scrub must fail closed');
  for (const source of Object.values(assets)) {
    assert(!source.includes('preview@example.invalid') && !source.includes('/__live-preview/token'),
      'Local preview fixture included in production asset');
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
  assert(Object.values(assets).some(text => text.includes('https://api.typebridge.net/api/v1')),
    'Enabled production build lacks the pinned account API');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, directory = 'dist'] = process.argv.slice(2);
  assert(mode === 'enabled' || mode === 'disabled', 'Expected enabled or disabled');
  const assetDir = join(directory, 'assets');
  const assets = Object.fromEntries(readdirSync(assetDir).filter(name => name.endsWith('.js'))
    .map(name => [name, readFileSync(join(assetDir, name), 'utf8')]));
  verifyLiveShareBuild(readFileSync(join(directory, 'editor.html'), 'utf8'), assets, mode === 'enabled');
}
