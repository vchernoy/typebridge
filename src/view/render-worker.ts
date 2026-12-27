/** Dedicated Worker of document-renderer.ts: the renderer that ActiveMD publishes as one file (#702 there). */
import { serveRender } from '@vchernoy/active-runtime/render/worker';

serveRender(self);
