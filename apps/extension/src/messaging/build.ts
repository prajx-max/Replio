/// <reference types="vite/client" />

// Select capabilities at build time. Neither imported settings nor a page
// message may enable the preview or opt into the local test hosts. The
// Playwright runner also imports our schemas directly, outside Vite.
export const businessPreview =
  import.meta.env?.MODE === 'business' ||
  import.meta.env?.MODE === 'business-fixture';
export const fixtureBuild =
  import.meta.env?.MODE === 'fixture' ||
  import.meta.env?.MODE === 'business-fixture';
