import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createShortLink, keepDiscarding, rememberCreatedShortLink, setShortLinkExpiry, uploadPreviewImage,
  type CreatedShort, type LinkPreviewText, type ShortExpiry,
} from '../editor/short-link';
import { SHARED_REMOVAL_KEY } from '../editor/shared-invalidation';
import { createShortLinkCreation } from './short-link-creation';

vi.mock('../editor/short-link', async (importOriginal) => ({
  ...await importOriginal<typeof import('../editor/short-link')>(),
  createShortLink: vi.fn(), keepDiscarding: vi.fn(), retryPendingDiscards: vi.fn(), rememberCreatedShortLink: vi.fn(),
  setShortLinkExpiry: vi.fn(), uploadPreviewImage: vi.fn(),
}));

const DAY = 86_400_000;
const made: CreatedShort = { ok: true, url: 'https://site.test/s/#abcdefgh01.key', id: 'abcdefgh01', deleteToken: 'token', expiresAt: DAY };
const PREVIEW: LinkPreviewText = { title: 'Title', description: '' };
let events: string[];
let ownerKey: string | null;

beforeEach(() => {
  events = [];
  ownerKey = null;
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'typebridge.shortLinkOwnerKey.v1' ? ownerKey : null) });
  vi.stubGlobal('navigator', { clipboard: { writeText: async (url: string) => { events.push(`copy ${url}`); } } });
  vi.mocked(createShortLink).mockImplementation(async ({ expires, ownerKey: key, sessionToken }) => {
    events.push(`upload ${expires} ${key ?? sessionToken ?? 'anonymous'}`);
    return { ...made };
  });
  vi.mocked(rememberCreatedShortLink).mockImplementation(({ expiresAt, expiryUnconfirmed, url }) => {
    events.push(`keep ${expiresAt}${expiryUnconfirmed ? ' unconfirmed' : ''}${url ? '' : ' without the link'}`);
    return true;
  });
  vi.mocked(setShortLinkExpiry).mockImplementation(async (_id, expires) => { events.push(`extend ${expires}`); return { ok: true, expiresAt: null }; });
  vi.mocked(uploadPreviewImage).mockImplementation(async () => { events.push('card'); return true; });
  vi.mocked(keepDiscarding).mockImplementation(async () => { events.push('discard'); return true; });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function setup(choices: { expires?: ShortExpiry; preview?: LinkPreviewText | 'empty'; token?: () => Promise<string | null>; card?: () => Promise<Blob | null> } = {}) {
  const panel = { hidden: false, isConnected: true };
  const page = { private: false };
  const creation = createShortLinkCreation({
    longUrl: () => 'https://site.test/read.html#doc=3.QUJD',
    base: () => 'https://site.test/',
    account: () => ({ expiries: async () => null, token: () => { events.push('token'); return choices.token?.() ?? Promise.resolve('session'); } }),
    keep: () => (page.private ? undefined : { title: 'Doc' }),
    panel,
    chosenExpiry: () => choices.expires ?? 7,
    preview: { chosen: () => choices.preview, cardFor: choices.card ?? (async () => new Blob()), focusTitle: () => { events.push('focus title'); } },
    result: { hold: () => { events.push('hold'); }, show: () => { events.push('show'); }, selectLink: () => { events.push('select'); } },
    setBusy: () => undefined,
    announce: (text) => { events.push(`“${text.split('.')[0]}”`); },
  });
  return { panel, page, ...creation };
}

it('sends no account token with a free link', async () => {
  await setup().create();
  expect(events).toEqual([
    '“Uploading encrypted copy…”', 'upload 7 anonymous', `keep ${DAY}`, 'hold', 'show', '“Short link ready”', `copy ${made.url}`, '“Short link ready”',
  ]);
});

it('uploads nothing without a session for a longer expiry, or without a preview title', async () => {
  await setup({ expires: 90, token: async () => { throw new Error('offline'); } }).create();
  await setup({ preview: 'empty' }).create();
  expect(events).toEqual([
    '“Uploading encrypted copy…”', 'token', '“Your sign-in has ended”',
    '“Uploading encrypted copy…”', '“Enter a preview title, or turn off the link preview”', 'focus title',
  ]);
});

it('makes a preview link for one day and marks its record before asking for a longer expiry (#521)', async () => {
  ownerKey = 'owner';
  await setup({ expires: 'never', preview: PREVIEW }).create();
  expect(events.slice(1, 9)).toEqual([
    'upload 1 owner', `keep ${DAY}`, 'hold', '“Setting the expiry…”', 'keep null unconfirmed', 'extend never', 'keep null', '“Uploading the link card…”',
  ]);
});

it.each([
  [{ ok: false, unknown: true } as const, []],
  [{ ok: false, unknown: false } as const, [`keep ${DAY}`]],
])('leaves the record marked only while the longer expiry may have been set: %o', async (answer, after) => {
  ownerKey = 'owner';
  vi.mocked(setShortLinkExpiry).mockResolvedValue(answer);
  await setup({ expires: 'never', preview: PREVIEW }).create();
  const marked = events.indexOf('keep null unconfirmed');
  expect(events.slice(marked + 1, events.indexOf('“Uploading the link card…”'))).toEqual(after);
});

it('decides what this browser may keep after the upload, not before', async () => {
  const section = setup();
  vi.mocked(createShortLink).mockImplementation(async () => { section.page.private = true; return { ...made }; });
  await section.create();
  expect(events).toContain(`keep ${DAY} without the link`);
});

it.each([[true, []], [false, ['discard']]])('shows nothing for an overtaken upload, and deletes a link it cannot keep: kept %s', async (kept, after) => {
  let finish!: (outcome: CreatedShort) => void;
  vi.mocked(createShortLink).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  vi.mocked(rememberCreatedShortLink).mockReturnValue(kept);
  const { create, cancel } = setup();
  const creating = create();
  cancel();
  events.length = 0;
  finish({ ...made });
  await creating;
  expect(events).toEqual(after);
});

/** Set by the test below: what happens while the request made with `during` is still running. */
let meanwhile: () => void;
const during = <T>(answer: T) => async (): Promise<T> => { meanwhile(); return answer; };

it.each<[string, () => Parameters<typeof setup>[0], string[]]>([
  ['the token for the upload', () => ({ expires: 90, token: during('session') }), []],
  ['the token for the upload, and there is none', () => ({ expires: 90, token: during(null) }), []],
  ['the token for the longer expiry', () => {
    let asked = 0;
    return { expires: 90, preview: PREVIEW, token: async () => { if (++asked === 2) meanwhile(); return 'session'; } };
  }, ['keep null unconfirmed', 'extend 90', 'keep null']],
  ['the longer expiry', () => {
    vi.mocked(setShortLinkExpiry).mockImplementation(during({ ok: true, expiresAt: null }));
    return { expires: 90, preview: PREVIEW };
  }, ['keep null']],
  ['drawing the card', () => ({ preview: PREVIEW, card: during(new Blob()) }), ['card']],
  ['uploading the card', () => { vi.mocked(uploadPreviewImage).mockImplementation(during(true)); return { preview: PREVIEW }; }, []],
  ['copying', () => { vi.stubGlobal('navigator', { clipboard: { writeText: during(undefined) } }); return {}; }, []],
  ['copying, and it is refused', () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { meanwhile(); throw new Error('refused'); } } });
    return {};
  }, []],
])('shows nothing more when overtaken during %s', async (_name, choose, after) => {
  const { create, cancel } = setup(choose());
  let overtaken = false;
  meanwhile = () => { overtaken = true; cancel(); events.length = 0; };
  await create();
  expect(overtaken).toBe(true);
  expect(events).toEqual(after);
});

it('deletes a link with a public preview that it cannot keep, and does not show it (#521)', async () => {
  ownerKey = 'owner';
  vi.mocked(rememberCreatedShortLink).mockReturnValue(false);
  await setup({ expires: 'never', preview: PREVIEW }).create();
  expect(events).toEqual([
    '“Uploading encrypted copy…”', 'upload 1 owner',
    '“This browser could not keep the link’s delete token, so the link with a public preview was not kept”', 'discard',
  ]);
});

it('does not keep the link itself when local data was cleared during the upload (#568)', async () => {
  let removal: string | null = null;
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === SHARED_REMOVAL_KEY ? removal : null) });
  vi.mocked(createShortLink).mockImplementation(async () => { removal = 'cleared'; return { ...made }; });
  await setup().create();
  expect(events).toContain(`keep ${DAY} without the link`);
});

it('leaves the clipboard and focus alone once Full link is chosen (#482 review)', async () => {
  const { create, panel } = setup();
  vi.mocked(createShortLink).mockImplementation(async () => { panel.hidden = true; return { ...made }; });
  await create();
  expect(events.slice(-2)).toEqual(['show', '“Short link ready”']);
});

it('leaves focus alone when the clipboard refuses after Full link was chosen (#482 review)', async () => {
  const { create, panel } = setup();
  vi.stubGlobal('navigator', { clipboard: { writeText: async () => { panel.hidden = true; throw new Error('refused'); } } });
  await create();
  expect(events.slice(-2)).toEqual(['show', '“Short link ready”']);
});
