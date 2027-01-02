import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SelectedLiveCopy } from './live-owner-copies';
import { createLiveOwnerPanel } from './live-owner-panel';
import { liveOwnerView } from './live-owner-presentation';
import { fakeDocument, listedCopy, liveIdentity } from './live-owner-test-fixtures';

let dom: ReturnType<typeof fakeDocument>;
beforeEach(() => { dom = fakeDocument(); });
afterEach(() => { vi.unstubAllGlobals(); });

const copy: SelectedLiveCopy = { page: { copies: [listedCopy('a')], next: null }, identity: liveIdentity('a'), role: 'edit', archived: false, linkRole: 'edit' };

function setup(canOpenOwner = true) {
  const events: string[] = [];
  const panel = createLiveOwnerPanel({
    document: dom.document, canOpenOwner,
    onPress: (control, button) => { events.push(`${control}: ${button.textContent}`); }, onChoose: id => { events.push(`choose ${id}`); }, onClose: () => { events.push('close'); },
  });
  panel.appendTo(dom.container as unknown as Element);
  return { events, panel, section: dom.container.children[0]! };
}
const select = (label: string) => dom.container.all().find(node => node.tagName === 'label' && node.textContent.startsWith(label))!.querySelector('select')!;

it('lists its controls in reading order', () => {
  const { section } = setup();
  expect([section.tagName, section.attributes.get('aria-label')]).toEqual(['section', 'Owner Live Share']);
  expect(section.children.map(node => node.tagName)).toEqual([
    'h3', 'p', 'label', 'label', 'p', 'p', 'button', 'button', 'div', ...Array.from({ length: 10 }, () => 'button')]);
  expect(section.all().filter(node => node.tagName === 'button').map(node => [node.type, node.textContent])).toEqual([
    'Create link', 'Copy link', 'Open owner Edit window', 'Open owner View window', 'Check shared state', 'Revoke access for everyone',
    'Reissue / change permission', 'Keep latest shared revision as local copy', 'Continue as a new working copy…', 'Shared history…',
    'Save Back to original…', 'Refresh / first page', 'Next page', 'Close owner controls',
  ].map(label => ['button', label]));
  const status = section.all().find(node => node.attributes.get('role') === 'status')!;
  expect([status.attributes.get('aria-live'), status.textContent]).toEqual(['polite', 'Links expire in 24 hours. A View or Edit link can be copied only in this owner session.']);
});

it('reports the pressed control, the chosen copy and Close', () => {
  const { events, panel } = setup();
  panel.showChoices(copy);
  dom.button('Revoke access for everyone').click();
  dom.button('Close owner controls').click();
  select('Working copy').value = copy.identity!.id;
  select('Working copy').dispatchEvent(new Event('change'));
  expect(events).toEqual(['revoke: Revoke access for everyone', 'close', `choose ${copy.identity!.id}`]);
});

it('offers View only first, and takes nothing else than Can edit for Edit', () => {
  const { panel } = setup();
  const permission = select('Link permission');
  expect([permission.value, permission.children.map(node => `${node.value}: ${node.textContent}`)]).toEqual(['view', ['view: View only', 'edit: Can edit']]);
  expect(panel.permission()).toBe('view');
  permission.value = 'edit';
  expect(panel.permission()).toBe('edit');
  permission.value = 'owner';
  expect(panel.permission()).toBe('view');
});

it('shows the selected copy and what can be done with it, and blocks everything but Close during an action', () => {
  const { panel, section } = setup();
  panel.showChoices(copy);
  panel.show(liveOwnerView(copy, true, false));
  expect(select('Working copy')).toMatchObject({ value: copy.identity!.id, disabled: false });
  expect(dom.button('Copy Edit link').disabled).toBe(false);
  expect(dom.button('Create link').disabled).toBe(true);
  expect(dom.button('Open owner Edit window').className).toBe('live-owner-primary');
  expect(section.querySelector('h4')!.textContent).toBe('Next: edit the shared working copy');
  panel.show(liveOwnerView(copy, true, true));
  expect(section.all().filter(node => (node.tagName === 'button' || node.tagName === 'select') && !node.disabled).map(node => node.textContent)).toEqual(['Close owner controls']);
});

it('gives the focus back to the pressed button or the nearest that can be used, unless the person moved it (#806)', () => {
  const { panel, section } = setup();
  const body = dom.body as unknown as Element;
  /** The label of the button that gets the focus after `pressed` was used, with the focus on `active` by then. */
  const restored = (shown: SelectedLiveCopy, pressed: string, active: unknown = body): string | undefined => {
    panel.show(liveOwnerView(shown, true, false));
    Object.assign(dom.document, { activeElement: active });
    const focused: string[] = [];
    for (const node of section.all()) {
      Object.assign(node, { focus: (options?: FocusOptions) => {
        focused.push(node.textContent);
        expect(options).toEqual({ preventScroll: true });
      } });
    }
    panel.restoreFocus(dom.button(pressed) as unknown as HTMLButtonElement);
    expect(focused.length).toBeLessThan(2);
    return focused[0];
  };
  expect(restored(copy, 'Revoke access for everyone')).toBe('Revoke access for everyone');
  expect(restored(copy, 'Create link')).toBe('Copy Edit link');
  expect(restored({ ...copy, linkRole: undefined }, 'Create link')).toBe('Open owner Edit window');
  expect(restored(copy, 'Next page')).toBe('Refresh / first page');
  // No focus at all, and a browser that leaves it on the disabled button for now.
  expect(restored(copy, 'Next page', null)).toBe('Refresh / first page');
  expect(restored(copy, 'Next page', dom.button('Next page'))).toBe('Refresh / first page');
  expect(restored(copy, 'Next page', dom.button('Close owner controls'))).toBeUndefined();
});

it('has no list without a listing, and no owner windows where none can be opened', () => {
  const { panel, section } = setup(false);
  const alone = { ...copy, page: undefined };
  panel.showChoices(alone);
  panel.show(liveOwnerView(alone, false, false));
  expect(select('Working copy').children).toEqual([]);
  expect(section.all().filter(node => node.hidden).map(node => node.className || node.textContent)).toEqual([
    'Working copy ', '', 'live-owner-windows', 'Open owner Edit window', 'Open owner View window', 'Keep latest shared revision as local copy',
    'Continue as a new working copy…', 'Refresh / first page', 'Next page',
  ]);
});

it('leaves the page empty', () => {
  const { panel, section } = setup();
  panel.announce('Link copied.');
  expect(dom.status()).toBe('Link copied.');
  panel.remove();
  expect([dom.container.children, section.children]).toEqual([[], []]);
});
