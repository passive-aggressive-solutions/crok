import { defineConfig } from 'astro/config';
export default defineConfig({ site: 'https://sample-controls.example', output: 'static', trailingSlash: 'always', build: { format: 'directory' }, compressHTML: true });
