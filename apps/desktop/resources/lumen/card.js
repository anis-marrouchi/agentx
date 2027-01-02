// A card of an issue: where it is and its state on top, its title, and three rows under a thin line (owner, checklist, last move). card-data.mjs wrote the words;
// this only lays them out. The card is whole from its first word on; a row the agent speaks about waits for that word. In Arabic it reads from the right.
const CARD = {edge: 690, value: -330, top: -268, title: -160, rule: -48, rows: {owner: 30, progress: 125, last: 220}};
function cardFigure(d, rtl, O, {line, label}) {
  const c = d.card, sg = rtl ? -1 : 1, start = d.items[0].at, {edge} = CARD;
  const said = Object.fromEntries(d.items.map(q => [q.row, q.at])), thin = {w: .3, plain: 1};
  // text that begins at x (0 is the middle of the card), on the side reading starts
  const from = (t, x, y, at, o) => { label(t, 0, y, at, {rows: 1, ...o}); const l = O.at(-1); l.x = sg * (x + l.hw); return l; };
  // the state: a ring while open, a tick once closed, and its word
  const word = from(c.state, 0, CARD.top, start, {max: 260, s: 46}), x = edge - 2 * word.hw;
  word.x = sg * (x + word.hw);
  const mark = sg * (x - 34), y = CARD.top;
  if (c.closed) line([[mark - 15, y], [mark - 4, y + 12], [mark + 17, y - 14]], start + .1, {w: .6, plain: 1, D: .3});
  else line(arc(mark, y, 14, 14, -90, 270), start + .1, {w: .6, plain: 1, D: .3});
  from(c.place, -edge, CARD.top, start, {max: x - 90 + edge, s: 40});
  // a long title takes two rows, and both begin at the same edge
  const when = said.title ?? start, fit = from(c.title, -edge, CARD.title, when, {max: 2 * edge, high: 150, rows: 2, s: 84});
  O.pop();
  fit.T.forEach((t, i) => from(t, -edge, CARD.title + (i - (fit.T.length - 1) / 2) * fit.lh, when + i * .15, {max: 2 * edge, s: fit.s}));
  line([[-sg * edge, CARD.rule], [sg * edge, CARD.rule]], start + .2, thin);
  for (const [row, at] of Object.entries(CARD.rows)) {
    const when = said[row] ?? start + .3, [name, value] = c.rows[row], bar = row === 'progress' && c.share != null;
    from(name, -edge, at, when, {max: 330, s: 46});
    const v = from(value, CARD.value, at, when + .1, {max: bar ? 480 : edge - CARD.value, s: 56});
    if (!bar) continue;
    const a = CARD.value + 2 * v.hw + 40, end = edge;
    line([[sg * a, at], [sg * end, at]], when + .15, thin);
    if (c.share) line([[sg * a, at], [sg * (a + (end - a) * c.share), at]], when + .3, {w: 1.1, plain: 1, k: 1});
  }
}
