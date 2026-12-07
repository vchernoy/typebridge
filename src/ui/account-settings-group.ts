/** The Account group also holds anonymous browser-owned short links (#483). */
export function accountSettingsGroup(panel: HTMLElement): HTMLElement {
  const existing = panel.querySelector<HTMLElement>('#settings-account');
  if (existing) return existing;
  const heading = document.createElement('h3');
  heading.id = 'settings-account-title';
  heading.textContent = 'Account';
  heading.tabIndex = -1;
  const group = document.createElement('div');
  group.id = 'settings-account';
  group.className = 'settings-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', heading.id);
  group.append(heading);
  const head = panel.querySelector('.settings-head');
  if (head) head.after(group);
  else panel.prepend(group);
  return group;
}
