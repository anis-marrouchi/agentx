// A card of an issue, of a test, of a pull or merge request, or of the work in a project: where it is and its state on top, its title, and three rows under a thin line. card-data.mjs wrote the words;
// this only lays them out. The title and each row are parts to touch (touch.js). The card is whole from its first word on; a row the agent speaks about waits for that word. In Arabic it reads from the right.
const CARD = {edge: 690, value: -330, top: -268, title: -160, rule: -48, rows: [30, 125, 220], list: [0, 72, 144], apart: 190, waits: 236};
function cardFigure(d, rtl, O, {line, label, mine}) {
  const c = d.card, sg = rtl ? -1 : 1, start = d.items[0].at, {edge} = CARD;
  const said = Object.fromEntries(d.items.map(q => [q.row, q.at])), thin = {w: .3, plain: 1};
  // text that begins at x (0 is the middle of the card), on the side reading starts
  const from = (t, x, y, at, o) => { label(t, 0, y, at, {rows: 1, ...o}); const l = O.at(-1); l.x = sg * (x + l.hw); return l; };
  if (c.work) return listFigure(c, {from, line, mine, sg, start, said, thin});
  // the state and its word: a ring while open, a tick once done, a cross when closed without a merge
  const word = from(c.state, 0, CARD.top, start, {max: 260, s: 46}), x = edge - 2 * word.hw;
  word.x = sg * (x + word.hw);
  const mark = sg * (x - 34), y = CARD.top;
  if (c.mark === 'tick') line([[mark - 15, y], [mark - 4, y + 12], [mark + 17, y - 14]], start + .1, {w: .6, plain: 1, D: .3});
  else if (c.mark === 'cross') for (const s of [1, -1]) line([[mark - 13, y - 13 * s], [mark + 13, y + 13 * s]], start + .1, {w: .6, plain: 1, D: .3});
  else line(arc(mark, y, 14, 14, -90, 270), start + .1, {w: .6, plain: 1, D: .3});
  from(c.place, -edge, CARD.top, start, {max: x - 90 + edge, s: 40});
  // a long title takes two rows, and both begin at the same edge
  const when = said.title ?? start, fit = from(c.title, -edge, CARD.title, when, {max: 2 * edge, high: 150, rows: 2, s: 84});
  O.pop();
  mine('title', () => fit.T.forEach((t, i) => from(t, -edge, CARD.title + (i - (fit.T.length - 1) / 2) * fit.lh, when + i * .15, {max: 2 * edge, s: fit.s})));
  line([[-sg * edge, CARD.rule], [sg * edge, CARD.rule]], start + .2, thin);
  for (const [i, row] of Object.keys(c.rows).entries()) mine(row, () => {
    const at = CARD.rows[i], when = said[row] ?? start + .3, [name, value] = c.rows[row], bar = row === c.bar && c.share != null;
    from(name, -edge, at, when, {max: 330, s: 46});
    const v = from(value, CARD.value, at, when + .1, {max: bar ? 480 : edge - CARD.value, s: 56});
    if (!bar) return;
    const a = CARD.value + 2 * v.hw + 40, end = edge;
    line([[sg * a, at], [sg * end, at]], when + .15, thin);
    if (c.share) line([[sg * a, at], [sg * (a + (end - a) * c.share), at]], when + .3, {w: 1.1, plain: 1, k: 1});
  });
}
// What is being worked on in a project: how many, the three that moved last, each with whose it is, and under a second line what waits.
function listFigure(c, {from, line, mine, sg, start, said, thin}) {
  const {edge} = CARD, rule = y => line([[-sg * edge, y], [sg * edge, y]], start + .2, thin);
  from(c.place, -edge, CARD.top, start, {max: 2 * edge, s: 40});
  mine('title', () => from(c.title, -edge, CARD.title, said.title ?? start, {max: 2 * edge, s: 84}));
  rule(CARD.rule);
  const row = (id, [name, value], y, at) => mine(id, () => { from(name, -edge, y, at, {max: 330, s: 42}); from(value, CARD.value, y, at + .1, {max: edge - CARD.value, s: 50}); });
  c.work.forEach((r, i) => row('work' + i, r, CARD.list[i], (said.work ?? start + .3) + i * .25));
  rule(CARD.apart);
  row('waits', c.rows.waits, CARD.waits, said.waits ?? start + .3);
}
