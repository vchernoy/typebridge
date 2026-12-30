import { expect, it } from 'vitest';
import { framedByTypeBridge } from './embed-frame';

type Win = Parameters<typeof framedByTypeBridge>[0];
const at = (origin: string) => ({ origin }) as Location;

it('keeps the embed attribution unless a same-origin TypeBridge page frames it (#677)', () => {
  const top = { location: at('https://typebridge.net') } as { parent?: unknown; location: Location };
  top.parent = top;
  expect(framedByTypeBridge(top as Win)).toBe(false);

  const sameOrigin = { parent: { location: at('https://typebridge.net') }, location: at('https://typebridge.net') };
  expect(framedByTypeBridge(sameOrigin as unknown as Win)).toBe(true);

  const otherSite = { parent: { location: at('https://blog.example') }, location: at('https://typebridge.net') };
  expect(framedByTypeBridge(otherSite as unknown as Win)).toBe(false);

  // A cross-origin parent's location throws on read in real browsers; sandboxed frames are opaque.
  const crossOrigin = { parent: { get location(): Location { throw new DOMException('blocked', 'SecurityError'); } }, location: at('https://typebridge.net') };
  expect(framedByTypeBridge(crossOrigin as unknown as Win)).toBe(false);
  const sandboxed = { parent: { location: at('https://typebridge.net') }, location: at('null') };
  expect(framedByTypeBridge(sandboxed as unknown as Win)).toBe(false);
});
