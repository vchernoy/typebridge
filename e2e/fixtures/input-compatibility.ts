import { createInputCompatibility } from '../../src/view/input-compatibility';

// Loaded as a module script so the Worker URL Vite builds from `import.meta.url` resolves as in the app.
(window as unknown as { CompatibilityFixture: unknown }).CompatibilityFixture = { createInputCompatibility };
