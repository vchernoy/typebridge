import { describe, expect, it } from 'vitest';
import { decodeSharePayload, sharePayloadFromHash, SHARE_DECOMPRESSED_MAX_BYTES } from '../editor/share-link';
import type { InputSnapshot } from '../editor/input-snapshot';
import type { StoredQuizState } from '../editor/quiz-state';
import { makeShareLink, shareContent, type ShareSurface } from './share-content';

const inputs: InputSnapshot = { version: 1, values: [['x', 2]] };
const quiz: StoredQuizState = { version: 1, groups: [{ group: 'g', fingerprint: 'f', status: 'started', inputs: [['x', 1]], responses: [] }] };
const base = () => 'https://site.test/';
const document = { title: 'Title', text: '**text**', format: 'markdown' };

describe('shareContent', () => {
  it('starts from the document’s own options, or the usual ones', () => {
    expect(shareContent({ title: 'T', text: '' })).toMatchObject({ format: 'plain', initial: { view: 'source', heading: true, edit: true } });
    expect(shareContent(document).initial.view).toBe('rendered');
    expect(shareContent({ ...document, view: 'source', heading: false, edit: false }).initial).toEqual({ view: 'source', heading: false, edit: false });
  });

  it('keeps quiz attempts only beside values a link can carry (#327)', () => {
    expect(shareContent({ ...document, inputs, quiz })).toMatchObject({ snapshot: inputs, quiz });
    expect(shareContent({ ...document, quiz })).toMatchObject({ snapshot: undefined, quiz: undefined });
    const broken = { version: 9, values: [] } as unknown as InputSnapshot;
    expect(shareContent({ ...document, inputs: broken, quiz })).toMatchObject({ snapshot: undefined, quiz: undefined });
  });
});

describe('makeShareLink', () => {
  const choices = { view: 'rendered', heading: true, edit: true, parameters: false } as const;
  const decoded = async (surface: ShareSurface, chosen: Parameters<typeof makeShareLink>[1]) => {
    const url = await makeShareLink(shareContent(surface), chosen, base);
    const result = await decodeSharePayload(sharePayloadFromHash(new URL(url!).hash), { inputSnapshots: true });
    return result.ok ? result.document : result.reason;
  };

  it('carries values and quiz attempts only when the person includes them', async () => {
    expect(await decoded({ ...document, inputs, quiz }, choices)).toEqual({ ...document, view: 'rendered', edit: true });
    expect(await decoded({ ...document, inputs, quiz }, { ...choices, parameters: true })).toEqual({ ...document, view: 'rendered', edit: true, inputs, quiz });
    expect(await decoded(document, { ...choices, parameters: true })).not.toHaveProperty('inputs');
  });

  it('carries the chosen reader options, not those the document came with', async () => {
    expect(await decoded(document, { view: 'source', heading: false, edit: false, parameters: false })).toEqual({ ...document, view: 'source', heading: false, edit: false });
  });

  it('makes no link for a document that is too large', async () => {
    expect(await makeShareLink(shareContent({ title: '', text: 'a'.repeat(SHARE_DECOMPRESSED_MAX_BYTES) }), choices, base)).toBeUndefined();
  });
});
