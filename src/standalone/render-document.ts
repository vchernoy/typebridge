import type { InputValue } from '@vchernoy/calc';
import { renderActive } from '@vchernoy/remark-active';
import { mountDocument } from '../view/mount-document';

/** Render on the page's own thread. Only for exported files: their policy allows no Worker. */
export function renderDocument(root: HTMLElement, text: string, locale: string, initialInputs?: ReadonlyMap<string, InputValue>, quizState?: unknown) {
  return mountDocument(root, renderActive(text, { locale, quizManifest: true }), locale, initialInputs, quizState);
}
