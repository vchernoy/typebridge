import { suppliesPageHeading } from '../read/view';
/**
 * Documents → Share link… (#39): a dialog that makes a share link for the shown title and
 * text, says plainly what sharing means, and copies the link. The link format and its limits
 * are in editor/share-link.ts; links open on the reading page (read.html).
 */
import type { ShortLinkAccountApi } from '../view/embed-api';
import { type ShareView, encodeSharePayload, shareLinkLength, shareUrl } from '../editor/share-link';
import { inspectInputSnapshot, type InputSnapshot } from '../editor/input-snapshot';
import { olderQuizValuesText, quizStartValues, storedQuizState, type StoredQuizState } from '../editor/quiz-state';
import { askConfirmChoice } from './confirm-dialog';
import { shortLinksAvailable } from '../editor/short-link';
import { createShortLinkSection, SHORT_LINK_PRIVACY_TEXT } from './short-link-section';

// Where the document is kept, whether opening it needs the internet and who can read it (#568). Keep this
// and SHORT_LINK_PRIVACY_TEXT short: Copy link stays on a phone screen without scrolling (#351).
export const SHARE_PRIVACY_TEXT = 'Anyone with the link can read this document. It is stored in the link; nothing is uploaded. Opening usually needs the internet. The link stays in browser history and where you paste it.';
const LONG_LINK_TEXT = 'This link is long. Some messengers, mail apps and social sites cut or refuse long links; if it does not open for the reader, export the document as a file instead.';
const LONG_LINK_SHORT_TEXT = 'This link is long. Some messengers, mail apps and social sites cut or refuse long links; choose Short link above for a link of about 60 characters, or export the document as a file.';
const TOO_LARGE_TEXT = 'This document is too large to share as a link. Export it as a file instead (▾ Documents → Export).';
const PREVIEW_CHARS = 280;

export type ShareDialogDeps = {
  /** Title (or the Untitled default) and text currently shown, like Export. */
  surface: () => { title: string; text: string; format?: string; view?: ShareView; edit?: boolean; heading?: false; inputs?: InputSnapshot; quiz?: StoredQuizState; previewOpen?: boolean };
  /** The site root links point to. */
  base: () => string;
  /** The signed-in account's short-link allowance (#435), in builds with accounts. */
  shortLinkAccount?: () => ShortLinkAccountApi | null;
  /** Whether this browser may keep a short link made here and its title, and for which document (#568). */
  keepShortLink?: () => { documentId?: string } | undefined;
  /** Ties a field for document language to the page's typing mode, where the page has one (#632). */
  followTyping?: (field: HTMLInputElement) => void;
  /** Optional visible page typing control inside the public preview fields (#635). */
  typingControl?: () => HTMLElement;
  returnFocus: () => HTMLElement;
  /** Optional page lifecycle guard for asynchronous opening. */
  current?: () => boolean;
  /** Received links may retain a disabled Edit hint that recipients cannot enable. */
  editLocked?: boolean;
  explainMissingInputs?: boolean;
  /** The short link this page was opened from (reading page): offered first, as it is. */
  openedShort?: { url: string; expiresAt: number | null };
};

/** "Never expires", or the date and time it stops working, in the reader's own format. */
export function openedShortExpiry(expiresAt: number | null, locale?: string): string {
  if (expiresAt === null) return 'Never expires.';
  return `Expires ${new Date(expiresAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}.`;
}

/**
 * A Share… button for the device's own share sheet (Messages, mail, messengers), only on touch
 * devices: desktop browsers often lack the sheet or refuse it, and Copy link already covers them.
 * Cancelling the sheet is not an error; any other refusal copies the link instead.
 */
function systemShareButton(id: string, url: () => string, title: string, status: HTMLElement): HTMLButtonElement | undefined {
  if (typeof navigator.share !== 'function' || !matchMedia('(pointer: coarse)').matches) return undefined;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = id;
  button.textContent = 'Share…';
  button.addEventListener('click', async () => {
    const target = url();
    if (!target) return;
    status.textContent = '';
    try {
      await navigator.share({ title, url: target });
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(target);
        status.textContent = 'Link copied.';
      } catch {
        status.textContent = 'Sharing is unavailable here. Use Copy link.';
      }
    }
  });
  return button;
}

/** A short preview of what the reader sees first. */
export function sharePreview(text: string): string {
  const trimmed = text.replace(/\s+$/, '');
  return trimmed.length > PREVIEW_CHARS ? trimmed.slice(0, PREVIEW_CHARS).replace(/\s+\S*$/, '') + '…' : trimmed;
}

/**
 * Which values the reader sees first, for the current state of Include current parameters (#568).
 * `older` names the values a started quiz brings along that are no longer the current ones (#598).
 */
export function shareValuesSummary(count: number, quiz: boolean, included: boolean, older: readonly string[] = []): string {
  const yours = [
    ...(count ? [`${count} current parameter${count === 1 ? '' : 's'}`] : []),
    ...(quiz ? ['current quiz answers and results'] : []),
  ].join(' and ');
  if (!yours) return 'This document has no current parameters to include.';
  return included ? `Readers start with your ${yours}.${olderQuizValuesText(older)}` : `Readers start with the author’s values${quiz ? ' and fresh quizzes' : ''}, not your ${yours}.`;
}

export async function openShareDialog(deps: ShareDialogDeps): Promise<void> {
  const surface = deps.surface();
  const { title, text } = surface;
  const format = surface.format ?? 'plain';
  let view: ShareView = surface.view ?? (format === 'markdown' ? 'rendered' : 'source');
  let showHeading = surface.heading !== false;
  const checked = surface.inputs && inspectInputSnapshot(surface.inputs);
  const snapshot = checked && checked.ok ? checked.snapshot : undefined;
  const include = document.createElement('input'); include.type = 'checkbox'; include.id = 'share-inputs';
  const inputLabel = document.createElement('label'); inputLabel.className = 'share-option';
  inputLabel.append(include, ' Include current parameters');
  const inputSummary = document.createElement('p');
  inputSummary.id = 'share-inputs-summary';
  include.setAttribute('aria-describedby', inputSummary.id);
  // Quiz attempts (#327) travel only with the parameters, under the same checkbox.
  const quiz = snapshot ? storedQuizState(surface.quiz) : undefined;
  const { older } = quizStartValues(quiz, snapshot?.values ?? []);
  inputSummary.setAttribute('aria-live', 'polite');
  const describeValues = (): void => {
    if (!snapshot) return;
    inputSummary.textContent = shareValuesSummary(snapshot.values.length, !!quiz, include.checked, older)
      + (snapshot.version === 3 ? ' Included parameters share text fields with everyone who has the link.' : '');
  };
  describeValues();
  const initialEdit = surface.edit !== false;
  const make = async (edit: boolean): Promise<string | undefined> => {
    const encoded = await encodeSharePayload({ title, text, format, view, edit: deps.editLocked ? initialEdit : edit, ...(showHeading ? {} : { heading: false } as const), ...(include.checked && snapshot ? { inputs: snapshot, ...(quiz ? { quiz } : {}) } : {}) }, { inputSnapshots: true, compact: true });
    return encoded.ok ? shareUrl(deps.base(), encoded.payload) : undefined;
  };
  const first = await make(initialEdit);
  if (deps.current && !deps.current()) return;
  const content = document.createElement('div');
  content.className = 'share-dialog';
  if (!first) {
    content.textContent = TOO_LARGE_TEXT;
    await askConfirmChoice({ title: 'Share link', message: content, cancelLabel: 'Close', closeInHeader: true, returnFocus: deps.returnFocus() });
    return;
  }

  const privacy = document.createElement('p');
  privacy.textContent = SHARE_PRIVACY_TEXT;

  const preview = document.createElement('div');
  preview.className = 'share-preview';
  preview.setAttribute('aria-label', format === 'markdown' ? 'Document source preview' : 'What the reader sees');
  const previewTitle = document.createElement('strong');
  previewTitle.textContent = title;
  previewTitle.hidden = !showHeading;
  const previewText = document.createElement('div');
  previewText.className = 'share-preview-text';
  previewText.textContent = sharePreview(text) || '(empty)';
  preview.append(previewTitle, previewText);
  const previewDisclosure = document.createElement('details');
  previewDisclosure.className = 'share-preview-disclosure';
  const previewSummary = document.createElement('summary');
  previewSummary.id = 'share-preview-toggle';
  previewSummary.textContent = 'Document preview';
  previewDisclosure.append(previewSummary, preview);
  // Preview anchors must not navigate away from the editor or replace its fragment.
  previewText.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest<HTMLAnchorElement>('a[href]');
    if (!anchor) return;
    event.preventDefault();
    if (!anchor.getAttribute('href')?.startsWith('#')) return;
    let id: string;
    try { id = decodeURIComponent(anchor.hash.slice(1)); } catch { return; }
    [...previewText.querySelectorAll('[id]')].find(element => element.id === id)?.scrollIntoView({ block: 'nearest' });
  });
  let previewGeneration = 0;
  let live: ReturnType<typeof import('../view/active-renderer').mountDocument> | undefined;
  let renderer: ReturnType<typeof import('../view/active-renderer').createDocumentRenderer> | undefined;
  const updatePreview = async (): Promise<void> => {
    const current = ++previewGeneration;
    renderer?.cancel();
    live?.destroy();
    live = undefined;
    previewTitle.hidden = !showHeading;
    previewText.className = 'share-preview-text';
    previewText.textContent = sharePreview(text) || '(empty)';
    preview.setAttribute('aria-label', format === 'markdown' ? 'Document source preview' : 'What the reader sees');
    if (!previewDisclosure.open || view !== 'rendered' || format !== 'markdown') return;
    try {
      const { createDocumentRenderer, mountDocument } = await import('../view/active-renderer');
      if (current !== previewGeneration) return;
      renderer ??= createDocumentRenderer();
      const rendered = await renderer.render(text, navigator.language);
      if (current !== previewGeneration) return;
      previewText.className = 'share-preview-rendered active-reading';
      live = mountDocument(previewText, rendered, navigator.language, include.checked && snapshot ? new Map(snapshot.values) : undefined);
      previewTitle.hidden = !showHeading || suppliesPageHeading(previewText.querySelector(':scope > .active-doc > :first-child'));
      preview.setAttribute('aria-label', 'Rendered document preview');
    } catch {
      if (current !== previewGeneration) return;
      live?.destroy();
      live = undefined;
      previewText.className = 'share-preview-text';
      previewText.textContent = 'Rendered preview unavailable. Source: ' + (sharePreview(text) || '(empty)');
    }
  };
  previewDisclosure.addEventListener('toggle', () => { void updatePreview(); });

  const editLabel = document.createElement('label');
  editLabel.className = 'share-option';
  const edit = document.createElement('input');
  edit.type = 'checkbox';
  edit.id = 'share-edit';
  edit.checked = initialEdit;
  edit.disabled = deps.editLocked === true;
  editLabel.append(edit, ' Readers can edit a copy');

  const headingLabel = document.createElement('label');
  headingLabel.className = 'share-option';
  const heading = document.createElement('input');
  heading.type = 'checkbox';
  heading.id = 'share-heading';
  heading.checked = showHeading;
  headingLabel.append(heading, ' Show title on the page');

  const viewLabel = document.createElement('label');
  viewLabel.className = 'share-option'; viewLabel.hidden = format !== 'markdown';
  viewLabel.textContent = 'Readers see: ';
  const viewSelect = document.createElement('select');
  viewSelect.id = 'share-view';
  for (const [value, text] of [['rendered', 'Rendered page'], ['source', 'Source']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = text; viewSelect.append(option);
  }
  viewSelect.value = view;
  viewLabel.append(viewSelect);
  const readerOptions = document.createElement('details');
  readerOptions.className = 'share-reader-options';
  const optionsSummary = document.createElement('summary');
  optionsSummary.id = 'share-options-toggle';
  const optionValues = document.createElement('span');
  optionValues.className = 'share-option-values';
  optionsSummary.append('Reader options', optionValues);
  readerOptions.append(optionsSummary, editLabel, headingLabel);
  if (format === 'markdown') readerOptions.append(viewLabel);
  const describeOptions = (): void => {
    optionValues.textContent = `${view === 'rendered' ? 'Rendered page' : 'Source'} · ${showHeading ? 'Title shown' : 'Title hidden'} · ${edit.checked ? 'Edit a copy shown' : 'Edit a copy hidden'}`;
  };
  describeOptions();

  const linkLabel = document.createElement('label');
  linkLabel.htmlFor = 'share-url';
  linkLabel.textContent = 'Link';
  // With short links available, the label names the full link for screen readers; the visible
  // choice above says which link this is.
  const link = document.createElement('input');
  link.type = 'text';
  link.id = 'share-url';
  link.readOnly = true;
  link.spellcheck = false;
  link.value = first;
  link.addEventListener('focus', () => { link.select(); });

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.id = 'share-copy';
  copy.textContent = 'Copy link';

  // Embedding is secondary to the link, so it stays collapsed like the preview.
  const embedDisclosure = document.createElement('details');
  embedDisclosure.className = 'share-embed-disclosure';
  const embedSummary = document.createElement('summary');
  embedSummary.id = 'share-embed-toggle';
  embedSummary.textContent = 'Embed on another website';
  const embedLabel = document.createElement('label');
  embedLabel.htmlFor = 'share-embed-code';
  embedLabel.className = 'visually-hidden';
  embedLabel.textContent = 'Embed code';
  const embedHint = document.createElement('p');
  embedHint.className = 'share-embed-hint';
  embedHint.textContent = 'Paste this HTML into a page that allows iframes. The document travels in the code, like the link.';
  const embedCode = document.createElement('textarea');
  embedCode.id = 'share-embed-code';
  embedCode.readOnly = true;
  embedCode.rows = 3;
  embedCode.spellcheck = false;
  embedCode.addEventListener('focus', () => embedCode.select());
  const copyEmbed = document.createElement('button');
  copyEmbed.type = 'button';
  copyEmbed.id = 'share-copy-embed';
  copyEmbed.textContent = 'Copy embed code';
  const makeEmbed = (url: string): string => {
    const target = new URL(url);
    target.pathname = '/embed.html';
    // Attribute-escape the entire URL before putting it in generated HTML.
    const safeUrl = target.toString().replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
    return '<iframe src="' + safeUrl + '" width="100%" height="450" style="border:0" loading="lazy" referrerpolicy="no-referrer" title="Interactive document"></iframe>';
  };
  const updateEmbed = (): void => {
    embedCode.value = link.value ? makeEmbed(link.value) : '';
    copyEmbed.disabled = !embedCode.value;
  };
  updateEmbed();

  const status = document.createElement('p');
  status.className = 'share-status';
  status.setAttribute('aria-live', 'polite');
  const lengthNote = (): string => (shareLinkLength(link.value) === 'long' ? (shortLinksAvailable() ? LONG_LINK_SHORT_TEXT : LONG_LINK_TEXT) : '');
  status.textContent = lengthNote();

  // Regenerating is async: only the latest request may write the link, and Copy link waits for
  // it, so a copied link always matches the checkbox (#247 review).
  // The field is emptied meanwhile, so no stale link can be copied by hand either.
  // Short links (#425) appear only when the API is configured; any option change voids a made link.
  let closeSheet = new AbortController();
  let signIn: (() => Promise<() => void>) | undefined;
  const short = shortLinksAvailable() ? createShortLinkSection({
    longUrl: () => link.value,
    base: deps.base,
    account: deps.shortLinkAccount,
    title: () => deps.surface().title,
    keep: () => {
      const kept = deps.keepShortLink?.();
      return kept && { title, ...kept };
    },
    followTyping: deps.followTyping,
    typingControl: deps.typingControl,
    requestSignIn: (run) => {
      // Clerk uses the same confirmation queue. Release Share before opening its prompts.
      signIn = run;
      closeSheet.abort();
    },
  }) : undefined;
  let generation = 0;
  const regenerate = (): void => {
    short?.invalidate();
    view = format === 'markdown' && viewSelect.value === 'rendered' ? 'rendered' : 'source';
    describeOptions();
    const current = ++generation;
    copy.disabled = true;
    link.value = '';
    updateEmbed();
    link.placeholder = 'Updating link…';
    void make(edit.checked).then(url => {
      if (current !== generation) return;
      if (!url) {
        link.placeholder = '';
        status.textContent = TOO_LARGE_TEXT;
        return;
      }
      link.value = url;
      updateEmbed();
      copy.disabled = false;
      status.textContent = lengthNote();
    });
  };
  include.addEventListener('change', () => { describeValues(); regenerate(); void updatePreview(); });
  edit.addEventListener('change', regenerate);
  heading.addEventListener('change', () => {
    showHeading = heading.checked;
    previewTitle.hidden = !showHeading || suppliesPageHeading(previewText.querySelector(':scope > .active-doc > :first-child'));
    regenerate();
  });
  viewSelect.addEventListener('change', () => { regenerate(); void updatePreview(); });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      status.textContent = 'Link copied.';
    } catch {
      link.focus();
      link.select();
      status.textContent = 'Copy unavailable. The link is selected; use your device’s copy command.';
    }
  });

  // Embed copying reports next to its own button: the link status sits in the full-link panel,
  // which is hidden while Short link is chosen (#482 review).
  const embedStatus = document.createElement('p');
  embedStatus.className = 'share-embed-status';
  embedStatus.setAttribute('aria-live', 'polite');
  copyEmbed.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(embedCode.value);
      embedStatus.textContent = 'Embed code copied.';
    } catch {
      embedCode.focus();
      embedCode.select();
      embedStatus.textContent = 'Copy unavailable. The embed code is selected; use your device’s copy command.';
    }
  });

  const row = document.createElement('div');
  row.className = 'share-link-row';
  row.append(link, copy);
  const systemFull = systemShareButton('share-system', () => (copy.disabled ? '' : link.value), title, status);
  if (systemFull) row.append(systemFull);
  const fullPanel = document.createElement('div');
  fullPanel.className = 'share-full-panel';
  fullPanel.append(row, status);
  embedDisclosure.append(embedSummary, embedHint, embedLabel, embedCode, copyEmbed, embedStatus);

  // Opened from a short link: that same link comes first, as it is. It keeps the document, options
  // and expiry it was made with, so nothing is asked; a new link (below) is for anything else.
  if (deps.openedShort) {
    const opened = deps.openedShort;
    const block = document.createElement('section');
    block.className = 'share-opened';
    block.setAttribute('aria-labelledby', 'share-opened-heading');
    const heading = document.createElement('p');
    heading.id = 'share-opened-heading';
    heading.className = 'share-opened-heading';
    heading.textContent = 'The short link you opened';
    const note = document.createElement('p');
    note.className = 'share-opened-note';
    note.textContent = `${openedShortExpiry(opened.expiresAt)} It shows the document as it was shared, without your changes to parameters.`;
    const field = document.createElement('input');
    field.type = 'text';
    field.id = 'share-opened-url';
    field.readOnly = true;
    field.spellcheck = false;
    field.value = opened.url;
    field.setAttribute('aria-labelledby', 'share-opened-heading');
    field.addEventListener('focus', () => { field.select(); });
    const openedStatus = document.createElement('p');
    openedStatus.className = 'share-status';
    openedStatus.setAttribute('aria-live', 'polite');
    const copyOpened = document.createElement('button');
    copyOpened.type = 'button';
    copyOpened.id = 'share-opened-copy';
    copyOpened.textContent = 'Copy link';
    copyOpened.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(opened.url);
        openedStatus.textContent = 'Link copied.';
      } catch {
        field.focus();
        field.select();
        openedStatus.textContent = 'Copy unavailable. The link is selected; use your device’s copy command.';
      }
    });
    const openedRow = document.createElement('div');
    openedRow.className = 'share-link-row';
    openedRow.append(field, copyOpened);
    const systemOpened = systemShareButton('share-opened-system', () => opened.url, title, openedStatus);
    if (systemOpened) openedRow.append(systemOpened);
    const newHeading = document.createElement('p');
    newHeading.className = 'share-opened-heading';
    newHeading.textContent = 'Or make a new link';
    block.append(heading, note, openedRow, openedStatus);
    content.append(block, newHeading);
  }

  // What the link contains comes first: parameters and reader options change it (#481).
  if (snapshot && (!deps.explainMissingInputs || snapshot.values.length || quiz)) content.append(inputLabel, inputSummary);
  else if (format === 'markdown' && deps.explainMissingInputs && !snapshot) {
    inputSummary.textContent = 'Readers start with the author’s values. ' + (surface.previewOpen
      ? 'Current ones are unavailable: Preview is still loading or could not read them.'
      : 'To include current ones, open Preview before sharing.');
    content.append(inputSummary);
  }
  content.append(readerOptions);

  // One link, two kinds (#481): the full link (default, nothing uploaded) or a short link, which
  // uploads an encrypted copy only when the person asks. The privacy text follows the choice.
  privacy.id = 'share-privacy';
  if (short) {
    const kind = document.createElement('fieldset');
    kind.className = 'share-kind';
    // One compact row, so Copy link stays on a short phone screen without scrolling (#351); the
    // privacy text right below says what each kind means.
    const legend = document.createElement('legend');
    legend.className = 'visually-hidden';
    legend.textContent = 'Link';
    kind.append(legend);
    const choice = (id: string, label: string, checked: boolean): HTMLInputElement => {
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'share-kind';
      input.id = id;
      input.checked = checked;
      const wrapper = document.createElement('label');
      wrapper.className = 'share-kind-option';
      wrapper.append(input, ' ', label);
      kind.append(wrapper);
      return input;
    };
    const full = choice('share-kind-full', 'Full link', true);
    const shortChoice = choice('share-short-toggle', 'Short link', false);
    linkLabel.className = 'visually-hidden';
    linkLabel.textContent = 'Full link address';
    let activated = false;
    const show = (): void => {
      const isShort = shortChoice.checked;
      privacy.textContent = isShort ? SHORT_LINK_PRIVACY_TEXT : SHARE_PRIVACY_TEXT;
      fullPanel.hidden = isShort;
      short.element.hidden = !isShort;
      if (isShort && !activated) { activated = true; short.activate(); }
    };
    full.addEventListener('change', show);
    shortChoice.addEventListener('change', show);
    content.append(kind, privacy, linkLabel, fullPanel, short.element);
    show();
  } else {
    content.append(privacy, linkLabel, fullPanel);
  }
  content.append(embedDisclosure, previewDisclosure);
  try {
    let onOpen: (() => void) | undefined;
    do {
      await askConfirmChoice({
        title: 'Share link', message: content, cancelLabel: 'Close', closeInHeader: true,
        returnFocus: deps.returnFocus(), signal: closeSheet.signal, onOpen,
      });
      if (!signIn) break;
      const run = signIn;
      signIn = undefined;
      onOpen = await run();
      closeSheet = new AbortController();
    } while (!deps.current || deps.current());
  } finally {
    ++generation;
    ++previewGeneration;
    // An upload still in flight finishes for a dialog nobody can reach: treat it as stale, so it is
    // kept in the made-links list or deleted outright (#431 review).
    short?.invalidate();
    renderer?.close();
    live?.destroy();
  }
}
