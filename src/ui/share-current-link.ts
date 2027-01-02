/**
 * Share → which full link is current. Making a link is async, so only the latest request may set it,
 * and there is no link meanwhile: one that is copied always matches the choices (#247 review).
 */
export type ShareLinkState = { kind: 'ready'; url: string } | { kind: 'updating' } | { kind: 'too-large' } | { kind: 'failed' };

export type CurrentShareLink = {
  /** Empty while the link is made again, when the document is too large for one and when making it failed. */
  url: () => string;
  /** The choices changed, or the last attempt failed: drops the link and makes another. */
  remake: () => void;
  /** Overtakes the request in flight, if any: it shows nothing more. */
  cancel: () => void;
};

/** `first` is empty when the link for the first choices could not be made; `make` rejects when it fails. */
export function createCurrentShareLink(first: string, make: () => Promise<string | undefined>, show: (state: ShareLinkState) => void): CurrentShareLink {
  let url = '';
  let generation = 0;
  const set = (state: ShareLinkState): void => {
    url = state.kind === 'ready' ? state.url : '';
    show(state);
  };
  set(first ? { kind: 'ready', url: first } : { kind: 'failed' });
  return {
    url: () => url,
    remake: () => {
      const current = ++generation;
      const settle = (state: ShareLinkState): void => { if (current === generation) set(state); };
      set({ kind: 'updating' });
      void make().then(
        (made) => settle(made ? { kind: 'ready', url: made } : { kind: 'too-large' }),
        () => settle({ kind: 'failed' }),
      );
    },
    cancel: () => { generation++; },
  };
}
