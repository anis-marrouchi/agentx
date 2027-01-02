// What mathjax.cjs is built from; see README.md.
import {mathjax} from 'mathjax-full/js/mathjax.js';
import {TeX} from 'mathjax-full/js/input/tex.js';
import {SVG} from 'mathjax-full/js/output/svg.js';
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js';
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js';
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/html/HtmlConfiguration.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const page = mathjax.document('', {InputJax: new TeX({packages: ['base', 'ams', 'html']}), OutputJax: new SVG({fontCache: 'none'})});
/** One expression as the tree of its <svg>, every letter as an outline. */
export const texTree = tex => adaptor.firstChild(page.convert(tex, {display: true}));
