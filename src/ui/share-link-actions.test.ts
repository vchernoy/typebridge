import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyOnClick, createSystemShareButton, LINK_COPY_TEXT } from './share-link-actions';
import { TestElement, testDocument } from './test-elements';

const refusal = (name: string) => Object.assign(new Error(name), { name });
let copied: string[];
let writeText: (text: string) => Promise<void>;
let share: ((data: ShareData) => Promise<void>) | undefined;
let touch: boolean;
let status: TestElement;
const as = <T>(element: TestElement): T => element as unknown as T;
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  copied = [];
  writeText = async (text) => { copied.push(text); };
  share = undefined;
  touch = true;
  status = new TestElement();
  vi.stubGlobal('document', testDocument);
  vi.stubGlobal('navigator', { clipboard: { writeText: (text: string) => writeText(text) }, get share() { return share; } });
  vi.stubGlobal('matchMedia', () => ({ matches: touch }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('copyOnClick', () => {
  function setup() {
    const button = new TestElement();
    const field = Object.assign(new TestElement(), { value: 'link' });
    const events: string[] = [];
    for (const type of ['focus', 'select']) field.addEventListener(type, () => { events.push(type); });
    copyOnClick(as(button), as(field), as(status), LINK_COPY_TEXT);
    return { button, field, events };
  }

  it('asks for the clipboard inside the click, with what the field shows then', async () => {
    const { button, field, events } = setup();
    field.value = 'newer link';
    button.dispatchEvent(new Event('click'));
    expect(copied).toEqual(['newer link']);
    await settle();
    expect(status.textContent).toBe('Link copied.');
    expect(events).toEqual([]);
  });

  it.each([
    ['refuses', () => { writeText = async () => { throw refusal('NotAllowedError'); }; }],
    ['has no clipboard', () => { vi.stubGlobal('navigator', {}); }],
  ])('selects the field where the browser %s', async (_case, arrange) => {
    arrange();
    const { button, events } = setup();
    button.dispatchEvent(new Event('click'));
    await settle();
    expect(events).toEqual(['focus', 'select']);
    expect(status.textContent).toBe(LINK_COPY_TEXT.refused);
  });
});

describe('createSystemShareButton', () => {
  const press = async (url = 'link'): Promise<string> => {
    const button = createSystemShareButton('share-system', () => url, 'Title', as(status));
    status.textContent = 'before';
    (button as unknown as TestElement).dispatchEvent(new Event('click'));
    await settle();
    return status.textContent;
  };

  it('is offered only on touch devices with a share sheet', () => {
    const offered = () => !!createSystemShareButton('share-system', () => '', '', as(status));
    expect(offered()).toBe(false);
    share = async () => undefined;
    expect(offered()).toBe(true);
    touch = false;
    expect(offered()).toBe(false);
  });

  it('shares the link that is current, and does nothing while there is none', async () => {
    const shared: ShareData[] = [];
    share = async (data) => { shared.push(data); };
    expect(await press('')).toBe('before');
    expect(await press()).toBe('');
    expect(shared).toEqual([{ title: 'Title', url: 'link' }]);
  });

  it('copies the link when the sheet is refused, but not when the person cancels it', async () => {
    share = async () => { throw refusal('AbortError'); };
    expect(await press()).toBe('');
    expect(copied).toEqual([]);
    share = async () => { throw refusal('NotAllowedError'); };
    expect(await press()).toBe('Link copied.');
    expect(copied).toEqual(['link']);
    writeText = async () => { throw refusal('NotAllowedError'); };
    expect(await press()).toBe('Sharing is unavailable here. Use Copy link.');
  });
});
