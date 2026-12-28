import { describe, expect, it } from 'vitest';
import { injectLiveEarlyEntry } from './live-entry';
describe('real opt-in early recipient entry', () => {
  it('captures only in a closure and imports the pinned entry after scrub', () => {
    const html = '<script>const localRecipientLaunch = null;</script>';
    for (const path of ['/src/view/live-production-entry.ts', '/assets/liveShare-ABC123.js']) {
      const enabled = injectLiveEarlyEntry(html, path);
      expect(enabled).toContain('launchLiveRecipient(captured)');
      expect(enabled).toContain('import("' + path + '")');
      expect(enabled).toContain('DOMContentLoaded');
      expect(enabled).not.toContain('window.');
      expect(enabled).not.toContain('localStorage');
    }
    expect(html).toContain('const localRecipientLaunch = null;');
  });
  it('rejects arbitrary imports or changed gates', () => {
    for (const path of ['https://evil.invalid/run.js', '/assets/../evil.js', '/assets/live.js?bad=1']) expect(() => injectLiveEarlyEntry('const localRecipientLaunch = null;', path)).toThrow();
    expect(() => injectLiveEarlyEntry('', '/assets/live.js')).toThrow();
  });
});
