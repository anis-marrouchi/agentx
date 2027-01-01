// node scripts/lumen-uicheck.mjs <answer id> <out folder>   Lumen's page in a headless browser, sound off: pictures of its states, clicks, errors. Never sends anything to an agent.
import {spawn} from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os';
const [id, out] = process.argv.slice(2), tmp = fs.mkdtempSync(os.tmpdir() + '/lu-'), z = n => new Promise(r => setTimeout(r, n)); fs.mkdirSync(out, {recursive: true});
const ch = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', '--mute-audio', '--use-angle=metal', '--enable-gpu', '--autoplay-policy=no-user-gesture-required', '--window-size=720,405', '--user-data-dir=' + tmp, 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
const bye = c => { ch.kill(); setTimeout(() => { fs.rmSync(tmp, {recursive: true, force: true, maxRetries: 5}); process.exit(c); }, 500); }; setTimeout(() => { console.log('TIMEOUT'); bye(2); }, 55000);
const port = await new Promise(ok => { let s = ''; ch.stderr.on('data', d => { s += d; const m = s.match(/127\.0\.0\.1:(\d+)/); if (m) ok(m[1]); }); });
let pg; while (!pg) { await z(100); pg = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page'); }
const ws = new WebSocket(pg.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); let n = 0; const w = new Map(), errs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') errs.push((d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 300)); w.get(d.id)?.(d); };
const cmd = (method, params = {}) => new Promise(ok => { w.set(++n, ok); ws.send(JSON.stringify({id: n, method, params})); });
const ev = async e => { const r = (await cmd('Runtime.evaluate', {expression: e, returnByValue: true, awaitPromise: true})).result; if (r.exceptionDetails) errs.push('EV ' + r.exceptionDetails.exception?.description); return r.result.value; };
const pic = async f => { await z(450); fs.writeFileSync(`${out}/${f}.png`, Buffer.from((await cmd('Page.captureScreenshot')).result.data, 'base64')); };
await cmd('Runtime.enable'); await cmd('Page.enable'); await cmd('Emulation.setDeviceMetricsOverride', {width: 720, height: 405, deviceScaleFactor: 2, mobile: false});
await cmd('Page.addScriptToEvaluateOnNewDocument', {source: `window.sent=[];window.webkit={messageHandlers:{win:{postMessage:m=>sent.push(m)}}};const realFetch=fetch;window.posts=[];window.fetch=(u,o)=>o?.method==='POST'&&u==='/ask'?(posts.push(o.body),Promise.resolve(new Response('{}'))):realFetch(u,o);`});
await cmd('Page.navigate', {url: `http://127.0.0.1:${process.env.PORT || 18882}/?id=${id}`}); for (let i = 0; i < 80 && !(await ev('window.ST?.ready')); i++) await z(100);
const hot = `document.body.classList.add('hot')`, res = {};
await ev(hot); await pic('1-first');
await ev(`$('play').click()`); await z(2500); res.plays = await ev('[a.paused, +a.currentTime.toFixed(1), +clock.toFixed(1)]');
await ev(`$('skip').click()`); await z(500); res.skip = await ev('[part(), +clock.toFixed(1), +starts[1].toFixed(1)]');
for (const [i, t] of JSON.parse(await ev(`JSON.stringify(run.places.map((p,i)=>[i,(starts[i+1]??a.duration)-.7]).filter(([i])=>run.places[i].draw))`))) { await ev(`a.pause();document.body.classList.remove('hot','still');a.currentTime=clock=${t}`); await ev(`$('bar').style.opacity=0`); await pic('draw-' + i); }
const tap = type => ev(`(() => { const b = boxes().find(b => b.item != null); if (!b) return null; const r = $('c').getBoundingClientRect(); $('c').dispatchEvent(new MouseEvent('${type}', {bubbles: true, cancelable: true, detail: 1, clientX: r.left + ((b.x0 + b.x1) / 2 + VW / 2) / VW * r.width, clientY: r.top + ((b.y0 + b.y1) / 2 + VH / 2) / VH * r.height})); return run.places[b.place].draw.items[b.item].t; })()`);
res.menu = [await tap('contextmenu'), await ev(`!$('pop').hidden`)]; await ev(`$('pop').hidden=true`);
res.tap = await tap('click'); await z(900); await pic('6-tap'); res.tapSent = await ev(`[a.paused, $('c').style.transform, run.sent, posts.pop()]`); await ev(`run.sent=false;closer();state();note()`); await z(800);
res.word = await ev(`(() => { const b = boxes().find(b => b.item == null); if (!b) return null; const r = $('c').getBoundingClientRect(); $('c').dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1, clientX: r.left + ((b.x0 + b.x1) / 2 + VW / 2) / VW * r.width, clientY: r.top + ((b.y0 + b.y1) / 2 + VH / 2) / VH * r.height})); return b.word; })()`); await z(300); res.wordSent = await ev(`posts.pop()`); await ev(`run.sent=false;closer();state();note()`); await z(800);
await ev(`$('bar').style.opacity='';${hot};$('back').click()`); await z(300); res.back = await ev('part()');
await ev(`$('words').click()`); await z(600); await pic('2-text'); await ev(`$('words').click();${hot};$('more').click()`); await pic('3-more'); await ev(`$('pop').hidden=true;$('track').onmousemove({clientX:400})`); await pic('4-peek'); await ev(`$('track').onmouseleave()`);
await ev(`$('speed').click()`); res.speed = await ev('[a.playbackRate,$("speed").textContent]'); await ev('setSpeed(1)');
await ev(`a.currentTime=clock=a.duration-.4;a.play()`); await z(2200); await ev(`document.body.classList.remove('hot')`); await pic('5-end'); res.end = await ev(`[$('ask').hidden,[...$('sum').children].map(b=>b.textContent),[...$('next2').children].map(b=>b.textContent)]`);
await ev(`$('next2').lastChild.click()`); await z(300); res.again = await ev('[posts,run.sent,$("ask").hidden,$("note").textContent]');
await ev(`looks('full')`); res.full = await ev('$("c").width'); res.native = await ev('sent'); res.errs = [...errs, ...await ev('ST.errs')]; console.log(JSON.stringify(res, null, 1)); bye(res.errs.length ? 1 : 0);
