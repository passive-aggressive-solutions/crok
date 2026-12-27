import { defineConfig } from 'astro/config';
// Static concept site. Built outside CROK (Astro is not a CROK dependency), then rebased by scripts/lab-sites.mjs.
export default defineConfig({ site: 'https://concept.example', output: 'static', trailingSlash: 'always', build: { format: 'directory', inlineStylesheets: 'never' }, compressHTML: true });
