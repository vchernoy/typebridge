/**
 * Share → which full link is current. Making a link is async, so only the latest request may set it,
 * and there is no link meanwhile: one that is copied always matches the choices (#247 review).
 */
export type ShareLinkState = { kind: 'ready'; url: string } | { kind: 'updating' } | { kind: 'too-large' };

export type CurrentShareLink = {
  /** Empty while the link is made again, and when the document is too large for one. */
  url: () => string;
  /** The choices changed: drops the link and makes another. */
  remake: () => void;
  /** Overtakes the request in flight, if any: it shows nothing more. */
  cancel: () => void;
};

export function createCurrentShareLink(first: string, make: () => Promise<string | undefined>, show: (state: ShareLinkState) => void): CurrentShareLink {
  let url = '';
  let generation = 0;
  const set = (state: ShareLinkState): void => {
    url = state.kind === 'ready' ? state.url : '';
    show(state);
  };
  set({ kind: 'ready', url: first });
  return {
    url: () => url,
    remake: () => {
      const current = ++generation;
      set({ kind: 'updating' });
      void make().then((made) => {
        if (current === generation) set(made ? { kind: 'ready', url: made } : { kind: 'too-large' });
      });
    },
    cancel: () => { generation++; },
  };
}
