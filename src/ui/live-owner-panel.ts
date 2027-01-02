/**
 * Live Share owner controls: their elements. It reports what the person presses or chooses and
 * shows what it is told; it knows neither the link nor the account.
 */
import type { LiveMode } from '../view/live-document-session';
import type { SelectedLiveCopy } from './live-owner-copies';
import { copyChoices, listingNotice, type LiveOwnerControl, type LiveOwnerView } from './live-owner-presentation';

const EXPLANATION = 'Share an encrypted working copy of the selected saved account document. The original changes only if you explicitly Save Back. Create makes a separate working copy; other previously created links may remain active. Revoke or reissue invalidates this working copy’s previous link for everyone. Switching copies or pages discards the copyable link in this panel, but does not revoke distributed links.';
const FIRST_STATUS = 'Links expire in 24 hours. A View or Edit link can be copied only in this owner session.';

/** In reading order, as in the panel: `restoreFocus` looks for the nearest button in it. */
const LABELS: Record<LiveOwnerControl, string> = {
  create: 'Create link',
  copy: 'Copy link',
  ownerEdit: 'Open owner Edit window',
  ownerView: 'Open owner View window',
  check: 'Check shared state',
  revoke: 'Revoke access for everyone',
  reissue: 'Reissue / change permission',
  keepLatest: 'Keep latest shared revision as local copy',
  continueCopy: 'Continue as a new working copy…',
  history: 'Shared history…',
  saveBack: 'Save Back to original…',
  firstPage: 'Refresh / first page',
  nextPage: 'Next page',
};
const CONTROLS = Object.keys(LABELS) as LiveOwnerControl[];

export type LiveOwnerPanelDeps = {
  document: Document;
  /** Owner windows can be opened here at all. */
  canOpenOwner: boolean;
  onPress: (control: LiveOwnerControl, button: HTMLButtonElement) => void;
  /** A listed copy's id, or '' for a new separate one. */
  onChoose: (id: string) => void;
  onClose: () => void;
};

export type LiveOwnerPanel = {
  appendTo: (container: Element) => void;
  /** Takes the controls off the page and empties them. */
  remove: () => void;
  /** The chosen Link permission for the next link. */
  permission: () => LiveMode;
  announce: (text: string) => void;
  showChoices: (copy: SelectedLiveCopy) => void;
  show: (view: LiveOwnerView) => void;
  /** Gives the focus back to the pressed button, or to the nearest one that can be used, unless the person moved it. */
  restoreFocus: (pressed: HTMLButtonElement) => void;
};

export function createLiveOwnerPanel(deps: LiveOwnerPanelDeps): LiveOwnerPanel {
  const doc = deps.document;
  const element = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, text = ''): HTMLElementTagNameMap[Tag] => {
    const made = doc.createElement(tag);
    if (text) made.textContent = text;
    return made;
  };
  const option = (value: string, label: string): HTMLOptionElement => {
    const made = element('option', label);
    made.value = value;
    return made;
  };
  const button = (label: string, press: (made: HTMLButtonElement) => void): HTMLButtonElement => {
    const made = element('button', label);
    made.type = 'button';
    made.addEventListener('click', () => press(made));
    return made;
  };
  const control = (name: LiveOwnerControl): HTMLButtonElement => button(LABELS[name], made => deps.onPress(name, made));

  const roleLabel = element('label', 'Link permission ');
  const role = element('select');
  role.append(option('view', 'View only'), option('edit', 'Can edit'));
  role.value = 'view';
  roleLabel.append(role);

  const copyLabel = element('label', 'Working copy ');
  const copySelect = element('select');
  copySelect.setAttribute('aria-label', 'Working copy');
  copySelect.addEventListener('change', () => deps.onChoose(copySelect.value));
  copyLabel.append(copySelect);
  const notice = element('p');

  const status = element('p', FIRST_STATUS);
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const buttons = Object.fromEntries(CONTROLS.map(name => [name, control(name)])) as Record<LiveOwnerControl, HTMLButtonElement>;
  buttons.ownerEdit.hidden = buttons.ownerView.hidden = !deps.canOpenOwner;

  const windows = element('div');
  windows.className = 'live-owner-windows';
  windows.setAttribute('role', 'group');
  windows.setAttribute('aria-label', 'Open the shared working copy');
  const windowsHeading = element('h4');
  const windowsHelp = element('p');
  const windowsActions = element('div');
  windowsActions.className = 'live-owner-window-actions';
  windowsActions.append(buttons.ownerEdit, buttons.ownerView);
  windows.append(windowsHeading, windowsHelp, windowsActions);

  const panel = element('section');
  panel.setAttribute('aria-label', 'Owner Live Share');
  panel.append(
    element('h3', 'Live Share (owner)'), element('p', EXPLANATION), roleLabel, copyLabel, notice, status,
    buttons.create, buttons.copy, windows, buttons.check, buttons.revoke, buttons.reissue, buttons.keepLatest, buttons.continueCopy,
    buttons.history, buttons.saveBack, buttons.firstPage, buttons.nextPage, button('Close owner controls', deps.onClose),
  );

  return {
    appendTo: container => container.append(panel),
    remove: () => {
      panel.replaceChildren();
      panel.remove();
    },
    permission: () => (role.value === 'edit' ? 'edit' : 'view'),
    announce: text => { status.textContent = text; },
    showChoices: ({ page, identity }) => {
      if (!page) return;
      copySelect.replaceChildren(...copyChoices(page, identity).map(({ value, label }) => option(value, label)));
      copySelect.value = identity?.id ?? '';
      notice.textContent = listingNotice(page);
    },
    show: view => {
      buttons.keepLatest.hidden = view.keepLatestHidden;
      buttons.continueCopy.hidden = view.continueCopyHidden;
      buttons.firstPage.hidden = buttons.nextPage.hidden = copyLabel.hidden = notice.hidden = view.listingHidden;
      for (const name of CONTROLS) buttons[name].disabled = view.blocked || !view.offered[name];
      role.disabled = copySelect.disabled = view.blocked;
      buttons.copy.textContent = view.copyLinkLabel;
      windows.hidden = view.windowsHidden;
      windowsHeading.textContent = view.windowsHeading;
      windowsHelp.textContent = view.windowsHelp;
      buttons.ownerEdit.className = view.recommendEdit ? 'live-owner-primary' : '';
    },
    restoreFocus: pressed => {
      // A disabled button loses the focus to the page; some browsers leave it on the button, where no key works (#806).
      const focused = doc.activeElement;
      if (focused && focused !== doc.body && focused !== pressed) return;
      const inOrder = CONTROLS.map(name => buttons[name]), at = inOrder.indexOf(pressed);
      // The pressed one, then those after it, then those before it. What is enabled is also shown.
      [...inOrder.slice(at), ...inOrder.slice(0, at).reverse()].find(button => !button.disabled)?.focus({ preventScroll: true });
    },
  };
}
