import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createShareLinkKind, SHARE_PRIVACY_TEXT } from './share-link-kind';
import { SHORT_LINK_PRIVACY_TEXT } from './short-link-section';
import { asTest, TestElement, testDocument } from './test-elements';

beforeEach(() => { vi.stubGlobal('document', testDocument); });
afterEach(() => { vi.unstubAllGlobals(); });

const element = () => new TestElement() as unknown as HTMLElement & HTMLLabelElement;

it('offers only the full link where short links are not configured', () => {
  const full = { label: element(), panel: element() };
  const [privacy, ...rest] = createShareLinkKind(full, undefined);
  expect(privacy!.textContent).toBe(SHARE_PRIVACY_TEXT);
  expect(rest).toEqual([full.label, full.panel]);
});

it('shows one kind with its privacy text, and asks the account once, only after Short link is chosen', () => {
  const full = { label: element(), panel: element() };
  const short = { element: element(), activate: vi.fn() };
  const [kind, privacy] = createShareLinkKind(full, short).map(asTest);
  const shortChoice = kind!.find('share-short-toggle')!;
  const choose = (isShort: boolean): void => {
    shortChoice.checked = isShort;
    (isShort ? shortChoice : kind!.find('share-kind-full')!).dispatchEvent(new Event('change'));
  };
  const shown = () => [privacy!.textContent, full.panel.hidden, short.element.hidden];
  expect(shown()).toEqual([SHARE_PRIVACY_TEXT, false, true]);
  expect(short.activate).not.toHaveBeenCalled();
  choose(true);
  expect(shown()).toEqual([SHORT_LINK_PRIVACY_TEXT, true, false]);
  choose(false);
  expect(shown()).toEqual([SHARE_PRIVACY_TEXT, false, true]);
  choose(true);
  expect(short.activate).toHaveBeenCalledTimes(1);
});
