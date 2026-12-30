import { renderActive } from '@vchernoy/remark-active';
import { createInputCompatibility } from '../../src/view/input-compatibility';

// Loaded as a module script so the Worker URL Vite builds from `import.meta.url` resolves as in the app.
// renderActive is here only to measure, in the test, how long the same source blocks a page.
(window as unknown as { CompatibilityFixture: unknown }).CompatibilityFixture = { createInputCompatibility, renderActive };
