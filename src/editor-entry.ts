import { bootEditorEntry } from './view/live-boot';

// This module and the early inline gate deliberately have no account/editor
// imports. Ordinary main (including its module-level side effects) loads only
// after we prove that this is not an attempted Live Share route.
void bootEditorEntry({
  location: window.location,
  history: window.history,
  root: document.documentElement,
  document,
  status: document.getElementById('live-boot-message'),
  close: document.getElementById('live-boot-close'),
  ordinary: () => import('./main'),
});
