# MathJax, in one file

`mathjax.cjs` is [MathJax](https://www.mathjax.org) 3.2.2 (`mathjax-full`, Apache-2.0, see `LICENSE`), its TeX reader and its outlines, packed into one file so Lumen sets math offline. `../math.mjs` is the only file that uses it. Do not edit it by hand.

To build it again, in an empty folder with `entry.js` from here:

```bash
npm init -y && npm install --ignore-scripts mathjax-full@3.2.2 esbuild@0.28.2
npx esbuild entry.js --bundle --minify --platform=node --format=cjs --legal-comments=none --outfile=mathjax.cjs
```
