import { expect, it } from 'vitest';
import { framedByWelcomeExample } from './embed-frame';

type Win = Parameters<typeof framedByWelcomeExample>[0];
/** A same-origin parent's iframe element; `matches` stands in for the selector the welcome satisfies. */
const frame = (welcome: boolean) => ({ frameElement: { matches: (selector: string) => welcome && selector === '#welcome-dialog > iframe.welcome-example' } }) as unknown as Win;

it('leaves out the embed attribution only inside the welcome example frame (#677, #755)', () => {
  expect(framedByWelcomeExample(frame(true))).toBe(true);
  // Another same-origin TypeBridge page, such as the editor, framing embed.html keeps the notice.
  expect(framedByWelcomeExample(frame(false))).toBe(false);
  // Top level, another site, and a frame sandboxed without allow-same-origin all see a null
  // frameElement: the sandboxed document's own origin is opaque (`self.origin === 'null'`),
  // although its `location.origin` still names TypeBridge.
  expect(framedByWelcomeExample({ frameElement: null })).toBe(false);
  // A browser that refuses the access instead of returning null keeps the notice too.
  const refused = { get frameElement(): Element { throw new DOMException('blocked', 'SecurityError'); } };
  expect(framedByWelcomeExample(refused)).toBe(false);
});
