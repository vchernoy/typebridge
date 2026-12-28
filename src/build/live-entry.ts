/** Enabled build only: embed an exact bundled launcher path in the *first*
 * classic inline script. Captured link parts never become window properties,
 * DOM events/attributes, storage, or URL parameters. Default HTML stays null. */
export function injectLiveEarlyEntry(html: string, modulePath: string): string {
  if (!(modulePath === '/src/view/live-production-entry.ts' || /^\/assets\/[A-Za-z0-9_-]+\.js$/.test(modulePath)))
    throw new Error('Invalid bundled Live Share entry');
  const needle = 'const localRecipientLaunch = null;';
  if (html.split(needle).length !== 2) throw new Error('Cannot locate early Live Share gate');
  return html.replace(needle, `const localRecipientLaunch = (captured) => {
          const launch = () => {
            void import(${JSON.stringify(modulePath)})
              .then(module => module.launchLiveRecipient(captured))
              .catch(() => {
                const status = document.getElementById("live-boot-message");
                if (status) status.textContent = "Live Share could not start. Reopen the original link.";
              });
          };
          if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", launch, { once: true });
          else launch();
        };`);
}
