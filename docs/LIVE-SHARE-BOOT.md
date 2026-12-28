#692 — disabled editor entry checkpoint

This is **not** a live document launch. It intentionally rejects all attempted
Live Share opens while the feature remains disabled. The ordinary editor cannot
accidentally restore a different local document behind a live link.

- First inline script in `editor.html` identifies the existing live route marker
  (`?live` or `#live=`), requests no-referrer for this page only, and replaces the
  full current address with a non-secret marker. It retains only a constant
  outcome, not a raw URL, token or document key. All live fragments are discarded
  while disabled, even syntactically incomplete ones.
- That script precedes the existing appearance/storage script. Live pages do
  not read the appearance preference or initialize the ordinary editor,
  account, renderer, recovery, analytics, or any live network transport.
- The entry module imports only the fail-closed decision/status helper. For
  ordinary pages it dynamically imports the unchanged main module, including
  existing comparison/embed paths. The fallback handles blocked inline
  execution by applying the live-only no-referrer policy and still declining live launch. The palette independently skips attempted live routes even if the first script was blocked. An accessible status replaces the
  ordinary editor UI; if history replacement fails, the user is instructed to
  close the window rather than copy the address.
- This cannot erase an originally copied link from clipboard/history of other
  applications or undo a navigation already received by a server. Live token
  and key must be delivered **only** in the URL fragment, never query/path.
- Before enabling, the earliest script must be reviewed to hand off the
  consumed capability once in memory to the authenticated transport/ordinary
  mounting seam, not reintroduce secrets into the URL, persistent storage, DOM,
  or global debug variables. This checkpoint deliberately has no enabled
  runtime toggle, embedded launch, owner UI, working-copy mount, or link
  publisher. The existing tested host factory remains unconnected.
- Tests execute the literal first and second scripts taken from editor.html
  using synthetic browser surfaces, then the actual entry decision/status
  helper. This is not real browser acceptance. The build and offline asset
  manifest must retain ordinary editor assets after entry dynamic import.
- The ordinary standalone service worker and update watcher initialize once
  after page load, or immediately when the delayed main module arrives after
  that event. This preserves offline support for delayed dynamic imports;
  embedded windows still leave registration to their host.
