import { defineConfig } from 'vite';

// The page loads only its own files and talks to nobody. Should a bug ever let
// foreign text into it, the browser still refuses to run or send anything.
const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

export default defineConfig({
  base: './', // works in any folder, such as /cybre3d/ on GitHub Pages
  build: {
    assetsInlineLimit: 0, // inlined files would need a weaker policy
    modulePreload: { polyfill: false },
  },
  plugins: [
    {
      name: 'content-security-policy',
      apply: 'build', // the development server needs inline scripts
      transformIndexHtml: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: contentSecurityPolicy },
          injectTo: 'head-prepend',
        },
      ],
    },
  ],
});
