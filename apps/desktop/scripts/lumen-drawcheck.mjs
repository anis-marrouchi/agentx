// node scripts/lumen-drawcheck.mjs <out folder> [pictures|counts|living|turning|picks|finger|cards|video] [samples, a pattern]   Drawings on a spoken line, in Lumen's own page in a headless browser: one picture per
// sample, taken when its last part is in. It starts its own server on a free port with an empty data folder, and stops it. Exit 1 on an error.
import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const out = path.resolve(process.argv[2] || "lumen-drawcheck"), only = process.argv[3], which = new RegExp(process.argv[4] || "")
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)) }) })

const plant = { kind: "flow", items: [{ t: "Seed", at: "seed" }, { t: "Water", at: "water" }, { t: "Flower", at: "flower", key: 1 }] }
const sum = { kind: "code", lang: "python", code: ["total = 0", "for p in prices:", "    total += p", "print(total)"] }
// As AgentX sends it: the facts it read, and the link and time under them.
const card = (facts, said) => ({ kind: "card", ref: facts.url, lang: "en", source: `${new URL(facts.url).host} · 09:00`, card: { what: "issue", project: "acme/shop", number: 12, title: "Show prices with tax in the basket", state: "open", owners: ["Robin"], done: 3, total: 5, moved: { at: 1767340800000 - 2 * 36e5, by: "Sam" }, read: 1767340800000, ...facts }, items: Object.entries(said).map(([row, at]) => ({ row, at })) })
const trial = (facts, said) => { const d = card({ title: "Basket: prices with tax", ...facts }, said); d.card = { ...d.card, what: "test", number: 15, result: "passed", done: 4, steps: 5, tested: { at: 1767340800000 - 2 * 36e5, by: "Sam" }, proves: { number: 12, title: "Show prices with tax in the basket" }, ...facts }; return d }
const work = (facts, said) => { const d = card(facts, said); d.card = { what: "list", project: "acme/shop", of: "issues", working: 7, items: [{ ref: "#12", title: "Show prices with tax in the basket", by: "Robin" }, { ref: "#18", title: "Send the bill by email", by: "Sam" }, { ref: "#9", title: "A faster start page" }], waits: { blocked: 1, hold: 5, review: 3 }, read: 1767340800000, ...facts }; return d }
const change = (facts, said) => { const d = card({ title: "Show prices with tax in the basket", ...facts }, said); d.card = { ...d.card, what: "change", number: 14, files: 6, checks: { passed: 18, failed: 0, running: 4 }, blocks: { why: "running" }, ...facts }; return d }
const SAMPLES = {
  code: { text: "We start at zero, then we take each price and add it to the total.", draw: { ...sum, items: [{ line: 1, at: "zero", val: "total = 0" }, { line: 2, part: "p", at: "each", note: "one price at a time" }, { line: 3, part: "+= p", at: "add", note: "the total grows", val: "total = 2" }] } },
  codechange: { text: "This prints the total, but when we double each price it prints twice as much.", draw: { ...sum, example: true, items: [{ line: 4, at: "prints", out: "5" }, { line: 3, to: "    total += p * 2", part: "* 2", at: "double", note: "only this is new" }, { line: 4, at: "twice", out: "10", val: "total = 10" }] } },
  codearabic: { text: "نبدأ من الصفر ثم نضيف كل سعر إلى المجموع ثم نطبع الناتج.", draw: { ...sum, items: [{ line: 1, at: "الصفر", note: "البداية من الصفر" }, { line: 3, part: "total += p", at: "نضيف", note: "نضيف كل سعر" }, { line: 4, at: "نطبع", note: "نطبع المجموع", out: "5" }] } },
  codelong: { text: "First we ask for the orders, then we keep the paid ones, and at the end we count them.", draw: { kind: "code", lang: "js", code: ["// how many orders are paid", "async function paidOrders(shop, day) {", "  const url = `/shops/${shop}/orders`;", "  const reply = await fetch(url);", "  const orders = await reply.json();", "  const paid = orders.filter(o => o.paid);", "  if (!paid.length) return 0;", "  console.log('paid', paid.length, day);", "  return paid.length;", "}"], items: [{ line: 4, part: "fetch(url)", at: "ask", note: "ask the shop" }, { line: 6, part: "o => o.paid", at: "keep", note: "only the paid ones are kept" }, { line: 9, at: "count", val: "paid.length = 3", out: "paid 3 2026-05-01\nfinished" }] } },
  codebroken: { text: "This code names a line that is not there, so its words show as they always did.", draw: { ...sum, items: [{ line: 9, at: "line" }] }, words: true },
  math: { text: "Twice a number plus three is eleven, so we subtract three on both sides, and then we divide by two and get four.", draw: { kind: "math", items: [{ tex: "\\hl{2x} + 3 = 11", at: "twice" }, { tex: "2x = 11 \\hl{- 3}", at: "subtract", note: "on both sides" }, { tex: "2x = \\hl{8}", at: "sides" }, { tex: "x = \\hl{\\frac{8}{2}} = 4", at: "divide", note: "by two" }] } },
  mathglide: { text: "Under the root stands b squared, and here we take away four a c, all of it over two a.", draw: { kind: "math", items: [{ tex: "x = \\frac{-b \\pm \\sqrt{\\hl{b^2} - 4ac}}{2a}", at: "squared" }, { tex: "x = \\frac{-b \\pm \\sqrt{b^2 - \\hl{4ac}}}{2a}", at: "four" }, { tex: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{\\hl{2a}}", at: "over", note: "twice the first one" }] } },
  matharabic: { text: "نجمع الأعداد من واحد إلى مئة ثم نضرب ثم نقسم على اثنين.", draw: { kind: "math", items: [{ tex: "\\hl{\\sum_{k=1}^{100} k} = \\frac{100 \\cdot 101}{2}", at: "نجمع", note: "مجموع الأعداد" }, { tex: "\\sum_{k=1}^{100} k = \\frac{\\hl{10100}}{2}", at: "نضرب", note: "نضرب أولا" }, { tex: "\\sum_{k=1}^{100} k = \\hl{5050}", at: "نقسم", note: "ثم نقسم" }] } },
  mathmatrix: { text: "Take the first row times the column, then the second and the last, and the result is this.", draw: { kind: "math", items: [{ tex: "\\begin{pmatrix} \\hl{1} & \\hl{2} \\\\ 3 & 4 \\\\ 5 & 6 \\\\ 7 & 8 \\end{pmatrix} \\begin{pmatrix} \\hl{1} \\\\ \\hl{2} \\end{pmatrix}", at: "first" }, { tex: "= \\left[\\begin{array}{c|c} 5 & 1 \\\\ 11 & 2 \\\\ 17 & 3 \\\\ 23 & 4 \\end{array}\\right]", at: "result" }] } },
  mathlong: { text: "One, two, three, four, five and six lines of it, each of them with a note.", draw: { kind: "math", example: true, items: ["one", "two", "three", "four", "five", "six"].map((at, i) => ({ at, tex: `(a+b)^${i + 2} = a^${i + 2} + \\hl{${i + 2}a^{${i + 1}}b} + \\cdots`, note: `line ${i + 1} of them all` })) } },
  mathbroken: { text: "This math cannot be set, so its words show as they always did.", draw: { kind: "math", items: [{ tex: "\\nonsense{2}", at: "math" }] }, words: true },
  cardgithub: { text: "This issue is about the prices. Robin has it, three of five points are done, and Sam wrote on it last.", draw: card({ forge: "github", url: "https://github.com/acme/shop/issues/12" }, { title: "issue", owner: "Robin", progress: "three", last: "Sam" }) },
  cardgitlab: { text: "This issue is about the prices. Robin has it, three of five points are done, and Sam wrote on it last.", draw: card({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/12" }, { title: "issue", owner: "Robin", progress: "three", last: "Sam" }) },
  cardarabic: { text: "هذه المهمة عن الأسعار وعند روبن وقد أنجز ثلاث نقاط من خمس.", draw: { ...card({ forge: "github", url: "https://github.com/acme/shop/issues/12", title: "عرض الأسعار مع الضريبة في السلة" }, { title: "المهمة", owner: "روبن", progress: "ثلاث" }), lang: "ar" } },
  cardclosed: { text: "That issue is closed, and its title is a long one.", draw: card({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/12", state: "closed", done: 0, total: 0, owners: [], moved: { at: 1767340800000 - 3 * 864e5 }, title: "Show the price with tax on every page of the shop, in the basket and on the bill for companies" }, { title: "issue" }) },
  changegithub: { text: "This request changes six files. Most checks have passed, and the merge waits for the last ones.", draw: change({ forge: "github", url: "https://github.com/acme/shop/pull/14", added: 214, removed: 38 }, { title: "request", changes: "six", checks: "checks", blocks: "merge" }) },
  changegitlab: { text: "This request changes six files. Two checks failed, and Sam asked for changes.", draw: change({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/merge_requests/14", checks: { passed: 20, failed: 2, running: 0 }, blocks: { why: "changes", by: "Sam" } }, { title: "request", changes: "six", checks: "checks", blocks: "Sam" }) },
  changearabic: { text: "هذا الطلب يغير ستة ملفات وقد نجحت أكثر الفحوص وبقيت مراجعة.", draw: { ...change({ forge: "github", url: "https://github.com/acme/shop/pull/14", title: "عرض الأسعار مع الضريبة في السلة", added: 214, removed: 38, blocks: { why: "review", by: "Robin" } }, { title: "الطلب", changes: "ستة", checks: "الفحوص", blocks: "مراجعة" }), lang: "ar" } },
  changemerged: { text: "That one is merged, and its title is a long one.", draw: change({ forge: "github", url: "https://github.com/acme/shop/pull/14", state: "merged", added: 1204, removed: 380, checks: { passed: 22, failed: 0, running: 0 }, blocks: { why: "none" }, ended: { at: 1767340800000 - 3 * 36e5, by: "Sam" }, title: "Show the price with tax on every page of the shop, in the basket and on the bill for companies" }, { title: "merged" }) },
  changeclosed: { text: "That one was closed and never merged.", draw: change({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/merge_requests/14", state: "closed", files: 1, checks: { passed: 0, failed: 0, running: 0 }, blocks: { why: "none" }, ended: { at: 1767340800000 - 3 * 864e5 } }, { title: "closed" }) },
  testpassed: { text: "This test passed. Four of five steps are ticked, Sam ran it, and it proves the prices.", draw: trial({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/15" }, { title: "test", steps: "Four", tester: "Sam", proves: "proves" }) },
  testfailed: { text: "This test failed. It has five steps, and Sam ran it.", draw: trial({ forge: "github", url: "https://github.com/acme/shop/issues/15", result: "failed", done: 0 }, { title: "test", steps: "five", tester: "Sam" }) },
  testarabic: { text: "نجح هذا الاختبار وقد أُنجزت أربع خطوات وهو يثبت الأسعار.", draw: { ...trial({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/15", title: "السلة والأسعار مع الضريبة", proves: { number: 12, title: "عرض الأسعار مع الضريبة" } }, { title: "الاختبار", steps: "أربع", proves: "يثبت" }), lang: "ar" } },
  worklab: { text: "Seven issues are being worked on. Robin has the prices. Nine others wait.", draw: work({ forge: "gitlab", url: "https://git.example.com/acme/shop" }, { title: "Seven", work: "Robin", waits: "wait" }) },
  workhub: { text: "Two pull requests are open, and nothing waits.", draw: work({ forge: "github", url: "https://github.com/acme/shop", of: "requests", working: 2, items: [{ ref: "#14", title: "Show prices with tax in the basket", by: "robin" }, { ref: "#16", title: "Send the bill by email", by: "sam" }], waits: { blocked: 0, hold: 0, review: 0 } }, { title: "Two", waits: "nothing" }) },
  workarabic: { text: "هناك سبع مهام جارية الآن وتسع أخرى في الانتظار.", draw: { ...work({ forge: "gitlab", url: "https://git.example.com/acme/shop", items: [{ ref: "#12", title: "عرض الأسعار مع الضريبة", by: "سامي" }, { ref: "#18", title: "إرسال الفاتورة بالبريد", by: "ليلى" }, { ref: "#9", title: "صفحة أسرع" }] }, { title: "سبع", waits: "الانتظار" }), lang: "ar" } },
  testwaits: { text: "Nobody has tried this one yet, and its title is a long one.", draw: trial({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/15", result: "none", done: 0, steps: 11, tested: undefined, title: "Prices with tax on every page of the shop, in the basket and on the bill for companies" }, { title: "one" }) },
  cardbroken: { text: "This card was never filled in, so its words show as they always did.", draw: { kind: "card", ref: "https://github.com/acme/shop/issues/12", items: [{ row: "title", at: "card" }] }, words: true },
  flow: { text: "You plant the seed, you water it every day, and after some weeks comes the flower.", draw: plant },
  late: { text: "You plant the seed. Then you water it every day. After some weeks comes the flower.", draw: plant, late: 450 },
  bars: { text: "Say the small shop sells ten cakes a day, and the big shop sells forty.", draw: { kind: "bars", example: true, items: [{ t: "Small shop", v: 10, at: "ten" }, { t: "Big shop", v: 40, at: "forty", key: 1 }] } },
  curve: { text: "Your debt grows slowly at first, and then the same rate makes it climb fast.", draw: { kind: "curve", example: true, x: [0, 10], y: [0, 30], xl: "years", yl: "debt", items: [{ f: "exp(x/3)", at: "grows" }, { p: [8, 14.4], t: "climbs fast", at: "climb" }] } },
  graphstudy: { text: "The curve crosses zero three times, it has a top here and a bottom there, and in the middle it falls with this slope.", draw: { kind: "curve", example: true, x: [-3, 3], y: [-5, 5], xl: "x", yl: "y", items: [{ f: "x^3-3*x", t: "x³ − 3x", at: "curve" }, { mark: "root", at: "zero" }, { mark: "highest", t: "Top", at: "top" }, { mark: "lowest", t: "Bottom", at: "bottom" }, { tangent: 0, t: "Slope =", at: "slope" }] } },
  grapharea: { text: "The line and the bow meet twice, and between them lies this area.", draw: { kind: "curve", example: true, x: [0, 5], y: [0, 5], xl: "Metres", yl: "Height", items: [{ f: "4*x-x^2", t: "Bow", at: "bow" }, { f: "x", t: "Line", at: "line" }, { mark: "meet", at: "twice" }, { area: [0, 3], between: true, t: "Area =", at: "area" }] } },
  graphbranches: { text: "This curve has two branches, it never touches this wall, and far out it comes close to this line.", draw: { kind: "curve", example: true, x: [-4, 6], y: [-6, 8], xl: "x", yl: "y", items: [{ f: "1/(x-1)+2", t: "1/(x−1) + 2", at: "curve" }, { asymptote: "x = 1", t: "x = 1", at: "wall" }, { asymptote: "y = 2", t: "y = 2", at: "line" }] } },
  graphfour: { text: "One grows in a line, two as a square, three as a cube and four slows down.", draw: { kind: "curve", source: "Worked out", x: [0, 4], y: [0, 10], xl: "Weeks", yl: "Litres", items: [{ f: "x", t: "Line", at: "one" }, { f: "x^2", t: "Square", at: "two" }, { f: "x^3", t: "Cube", at: "three" }, { f: "3*log(x+1)", t: "Slows down", at: "four" }] } },
  grapharabic: { text: "يرتفع المنحنى إلى أعلى نقطة ثم ينزل ويقطع المحور هنا والمساحة تحته هكذا.", draw: { kind: "curve", example: true, x: [-1, 5], y: [-3, 5], xl: "الزمن بالثواني", yl: "الارتفاع", items: [{ f: "4*x-x^2", t: "المنحنى", at: "المنحنى" }, { mark: "highest", t: "أعلى نقطة =", at: "أعلى" }, { mark: "root", at: "المحور" }, { tangent: 3, t: "الميل =", at: "هنا" }, { area: [0, 4], t: "المساحة =", at: "والمساحة" }] } },
  graphbroken: { text: "This graph asks for a mark that does not exist, so its words show as they always did.", draw: { kind: "curve", example: true, x: [0, 4], y: [0, 4], items: [{ f: "x", at: "graph" }, { mark: "middle", at: "mark" }] }, words: true },
  varytable: { text: "The function goes up to minus one, then down until one, and then up again, and at each place it has this value.", draw: { kind: "vary", example: true, f: "x^3-3*x", x: [-3, 3], items: [{ row: "x", at: "places" }, { row: "slope", at: "goes" }, { row: "f", at: "value" }] } },
  varyrounded: { text: "The sine goes up, then down, then up again, and at each place it has this value.", draw: { kind: "vary", example: true, f: "sin(x)", x: [0, 6], items: [{ row: "x", at: "sine" }, { row: "slope", at: "down" }, { row: "f", at: "value" }] } },
  varyarabic: { text: "يرتفع ثم ينخفض ثم يرتفع، وهذه قيمته في كل نقطة.", draw: { kind: "vary", example: true, f: "x^2-4*x+3", x: [0, 5], items: [{ row: "x", at: "يرتفع" }, { row: "slope", at: "ينخفض" }, { row: "f", at: "قيمته" }] } },
  varybroken: { text: "This table is for a formula with a gap in it, so its words show as they always did.", draw: { kind: "vary", example: true, f: "1/x", x: [-1, 1], items: [{ row: "x", at: "table" }] }, words: true },
  classorder: { text: "An order contains lines, each line points to a product, and a gift order is an order too.", draw: { kind: "diagram", type: "class", items: [{ id: "order", t: "Order", has: ["total: number", "paidAt: Date"], does: ["pay()", "cancel()"], at: "order" }, { id: "line", t: "OrderLine", has: ["quantity: number"], at: "lines" }, { id: "product", t: "Product", has: ["name: string", "price: number"], at: "product" }, { id: "gift", t: "GiftOrder", does: ["wrap()"], at: "gift" }], links: [{ from: "order", to: "line", how: "owns", t: "1..*", at: "contains" }, { from: "line", to: "product", how: "has", t: "1", at: "points" }, { from: "gift", to: "order", how: "is a", at: "is" }] } },
  classlarge: { text: "Here is the whole shop, with its people, its orders, its payments and its stores.", draw: { kind: "diagram", type: "class", items: [{ id: "user", t: "User", has: ["id: UUID", "email: string"], does: ["signIn()"], at: "people" }, { id: "customer", t: "Customer", has: ["address: Address"], at: "people" }, { id: "order", t: "Order", has: ["id: UUID", "total: Money", "state: OrderState"], does: ["pay()", "cancel()", "refund()"], at: "orders" }, { id: "line", t: "OrderLine", has: ["quantity: number"], at: "orders" }, { id: "pay", t: "PaymentProvider", does: ["charge(amount: Money)", "refund(id: UUID)"], at: "payments" }, { id: "card", t: "CardPayment", does: ["charge(amount: Money)"], at: "payments" }, { id: "store", t: "Store", has: ["name: string"], at: "stores" }, { id: "stock", t: "StockItem", has: ["count: number", "reserved: number"], at: "stores" }], links: [{ from: "customer", to: "user", how: "is a" }, { from: "customer", to: "order", how: "has", t: "0..*" }, { from: "order", to: "line", how: "owns", t: "1..*" }, { from: "order", to: "pay", how: "uses", t: "pays with" }, { from: "card", to: "pay", how: "implements" }, { from: "store", to: "stock", how: "owns", t: "0..*" }, { from: "line", to: "stock", how: "uses", t: "reserves" }, { from: "order", to: "store", how: "uses" }] } },
  classself: { text: "A folder holds files, and a folder can hold other folders.", draw: { kind: "diagram", type: "class", items: [{ id: "f", t: "Folder", has: ["name: string"], does: ["open()"], at: "folder" }, { id: "x", t: "File", has: ["size: number"], at: "files" }], links: [{ from: "f", to: "x", how: "owns", t: "0..*", at: "files" }, { from: "f", to: "f", how: "has", t: "0..*", at: "other" }] } },
  classarabic: { text: "الطلب يملك سطورا وكل سطر يشير إلى منتج والهدية نوع من الطلب.", draw: { kind: "diagram", type: "class", items: [{ id: "a", t: "الطلب", has: ["المجموع", "التاريخ"], does: ["ادفع"], at: "الطلب" }, { id: "b", t: "السطر", has: ["الكمية"], at: "سطورا" }, { id: "c", t: "المنتج", has: ["الاسم", "السعر"], at: "منتج" }, { id: "d", t: "هدية", at: "والهدية" }], links: [{ from: "a", to: "b", how: "owns", t: "1..*", at: "يملك" }, { from: "b", to: "c", how: "has", t: "1", at: "يشير" }, { from: "d", to: "a", how: "is a", at: "نوع" }] } },
  classbroken: { text: "This diagram has a link to a box that is not there, so its words show as they always did.", draw: { kind: "diagram", type: "class", items: [{ id: "a", t: "Order", at: "diagram" }], links: [{ from: "a", to: "b", how: "owns", at: "link" }] }, words: true },
  sequencelogin: { text: "The browser sends the password, the server asks the database, gets the user back, checks it and returns a token.", draw: { kind: "diagram", type: "sequence", items: [{ id: "b", t: "Browser", at: "browser" }, { id: "s", t: "Server", at: "server" }, { id: "d", t: "Database", at: "database" }], links: [{ from: "b", to: "s", t: "POST /login", at: "sends" }, { from: "s", to: "d", t: "findUser(email)", at: "asks" }, { from: "d", to: "s", how: "reply", t: "the user", at: "user" }, { from: "s", to: "s", t: "check password", at: "checks" }, { from: "s", to: "b", how: "reply", t: "200 OK, token", key: true, at: "token" }] } },
  sequencelarge: { text: "Here is the whole payment from the first click to the message that says it is paid.", draw: { kind: "diagram", type: "sequence", items: ["Customer", "Web shop", "Order service", "Payment provider", "Bank", "Mail"].map((t, i) => ({ id: String(i), t, at: "payment" })), links: [[0, 1, "click Pay"], [1, 2, "createOrder(cart)"], [2, 2, "reserve the stock"], [2, 3, "charge(order)"], [3, 4, "ask for approval"], [4, 3, "approved", "reply"], [3, 2, "payment id", "reply"], [2, 5, "send the receipt"], [5, 0, "Your order is paid"], [2, 1, "order is paid", "reply"], [1, 0, "show the thank you page", "reply"], [0, 1, "close"]].map(([from, to, t, how]) => ({ from: String(from), to: String(to), t, ...(how ? { how } : {}) })) } },
  sequencearabic: { text: "الزبون يطلب والمتجر يسأل المخزن ثم يعود الجواب ويصل التأكيد.", draw: { kind: "diagram", type: "sequence", items: [{ id: "a", t: "الزبون", at: "الزبون" }, { id: "b", t: "المتجر", at: "والمتجر" }, { id: "c", t: "المخزن", at: "المخزن" }], links: [{ from: "a", to: "b", t: "أريد هذا الكتاب", at: "يطلب" }, { from: "b", to: "c", t: "هل هو موجود؟", at: "يسأل" }, { from: "c", to: "b", how: "reply", t: "نعم", at: "الجواب" }, { from: "b", to: "a", how: "reply", t: "تم الطلب", at: "التأكيد", key: true }] } },
  mind: { text: "The move has three parts: the flat, the money and the people. The flat needs a contract and keys, the money is rent and a deposit, and the people are friends and a driver.", draw: { kind: "diagram", type: "mind", items: [{ id: "m", t: "The move", at: "move" }, { id: "f", t: "The flat", at: "flat" }, { id: "g", t: "The money", at: "money" }, { id: "p", t: "The people", at: "people" }, { t: "Contract", in: "f", at: "contract" }, { t: "Keys", in: "f", at: "keys" }, { t: "Rent", in: "g", at: "rent", key: 1 }, { t: "Deposit", in: "g", at: "deposit" }, { t: "Friends", in: "p", at: "friends" }, { t: "Driver", in: "p", at: "driver" }] } },
  mindarabic: { text: "السفر فيه ثلاثة أمور: الطريق والمال والوقت، وفي الطريق القطار والحافلة.", draw: { kind: "diagram", type: "mind", items: [{ id: "s", t: "السفر", at: "السفر" }, { id: "r", t: "الطريق", at: "الطريق" }, { id: "m", t: "المال", at: "والمال" }, { id: "w", t: "الوقت", at: "والوقت", closed: true }, { t: "القطار", in: "r", at: "القطار" }, { t: "الحافلة", in: "r", at: "والحافلة" }, { t: "الصباح", in: "w", at: "والوقت" }, { t: "المساء", in: "w", at: "والوقت" }] } },
  mindlarge: { text: "Here is the whole year with everything that we want to do in it, at home, at work and far away.", draw: { kind: "diagram", type: "mind", items: [{ id: "y", t: "Our year", at: "year" }, ...["Home", "Work", "Travel", "Health"].flatMap((t, i) => [{ id: t, t, at: "everything" }, ...["Plan it together", "Pay for it", "Do it in spring", "Look back", "Ask Robin"].slice(0, 4 + (i < 3)).map((n, k) => ({ id: t + k, t: n, in: t, at: k > 2 ? "away" : "home" }))])] } },
  changemind: { text: "The move has a flat, the money and people. We open the money: rent and deposit. Now we add insurance to it, we look only at the money, and then at all of it again.", looks: [2150, 2500, 3900], all: 7, draw: { kind: "diagram", type: "mind", items: [{ id: "m", t: "The move", at: "move" }, { id: "f", t: "The flat", at: "flat" }, { id: "g", t: "The money", at: "money", closed: true }, { id: "p", t: "The people", at: "people" }, { t: "Rent", in: "g", at: "money" }, { t: "Deposit", in: "g", at: "money" }], change: [{ open: "The money", at: "open" }, { add: { t: "Insurance", in: "g" }, at: "insurance" }, { zoom: "The money", at: "only" }, { zoom: "all", at: "again" }] } },
  changeclass: { text: "An order has lines. Now a product comes in, the order gets a date, and we light the product.", looks: [1000], all: 5, draw: { kind: "diagram", type: "class", items: [{ id: "o", t: "Order", has: ["total: number"], at: "order" }, { id: "l", t: "OrderLine", has: ["quantity: number"], at: "lines" }], links: [{ from: "o", to: "l", how: "owns", t: "1..*", at: "lines" }], change: [{ add: { id: "p", t: "Product", has: ["price: number"] }, links: [{ from: "l", to: "p", how: "uses" }], at: "product" }, { set: "o", has: ["total: number", "paidAt: Date"], at: "date" }, { select: "Product", at: "light" }] } },
  changesequence: { text: "The browser asks the server and gets an answer. But first the server asks the database too.", all: 6, draw: { kind: "diagram", type: "sequence", items: [{ id: "b", t: "Browser", at: "browser" }, { id: "s", t: "Server", at: "server" }], links: [{ from: "b", to: "s", how: "call", t: "asks", at: "asks" }, { from: "s", to: "b", how: "reply", t: "answer", at: "answer" }], change: [{ add: { id: "d", t: "Database" }, links: [{ from: "s", to: "d", how: "call", t: "asks too" }], at: "database" }] } },
  solidsphere: { text: "Take a ball with a radius of three. Put a cylinder around it that just fits. The skin of the ball is as large as the side of that cylinder, and every slice of them too.", draw: { kind: "solid", shape: "sphere", r: 3, unit: "cm", around: "cylinder", example: true, items: [{ part: "radius", t: "Radius", at: "radius" }, { part: "around", t: "Cylinder", at: "cylinder" }, { part: "surface", t: "Sphere 4πr²", value: true, at: "skin" }, { part: "side", t: "Side 2πr · 2r", value: true, at: "side" }, { part: "band", t: "One slice", key: true, at: "slice" }] } },
  solidcone: { text: "A cone has a radius, a height and a slant. Its side is round, its base is flat, and its volume is a third of the cylinder.", looks: [1500], draw: { kind: "solid", shape: "cone", r: 3, h: 4, unit: "cm", example: true, items: [{ part: "radius", t: "Radius", at: "radius" }, { part: "height", t: "Height", at: "height" }, { part: "slant", t: "Slant", value: true, key: true, at: "slant" }, { part: "side", t: "Side", value: true, at: "side" }, { part: "base", t: "Base", value: true, at: "base" }, { part: "volume", t: "Volume", value: true, at: "volume" }] } },
  solidcylinder: { text: "Here is a can with its radius and its height. Now we open it and look inside.", looks: [1500, 1800], draw: { kind: "solid", shape: "cylinder", items: [{ part: "radius", t: "Radius", at: "radius" }, { part: "height", t: "Height", at: "height" }, { part: "cut", t: "Inside: 2r times h", at: "open" }] } },
  solidballcut: { text: "We cut the ball in the middle and find a circle inside.", looks: [700], draw: { kind: "solid", shape: "sphere", items: [{ part: "shape", t: "Ball", at: "ball" }, { part: "cut", t: "A circle", at: "middle" }, { part: "radius", t: "Radius", at: "circle" }] } },
  solidcube: { text: "A cube has the same edge everywhere, and each of its faces is a square.", draw: { kind: "solid", shape: "cube", a: 2, unit: "m", example: true, items: [{ part: "edge", t: "Edge", at: "edge" }, { part: "face", t: "Face", value: true, at: "faces" }] } },
  solidpyramid: { text: "The pyramid stands on a square, its height goes up in the middle and its slant runs down a side.", draw: { kind: "solid", shape: "pyramid", a: 6, h: 4, unit: "m", example: true, items: [{ part: "base", t: "Square base", at: "square" }, { part: "height", t: "Height", at: "height" }, { part: "slant", t: "Slant", value: true, at: "slant" }, { part: "side", t: "One side", value: true, at: "side" }] } },
  solidarabic: { text: "هذه كرة ونصف قطرها ثلاثة وحولها أسطوانة ومساحة الكرة تساوي جانب الأسطوانة.", draw: { kind: "solid", shape: "sphere", r: 3, unit: "سم", around: "cylinder", example: true, items: [{ part: "radius", t: "نصف القطر", at: "قطرها" }, { part: "around", t: "أسطوانة", at: "أسطوانة" }, { part: "surface", t: "مساحة الكرة", value: true, at: "ومساحة" }, { part: "side", t: "الجانب", value: true, at: "جانب" }] } },
  solidbroken: { text: "This cone has no height, so its words show as they always did.", draw: { kind: "solid", shape: "cone", r: 2, items: [{ part: "radius", t: "Radius", at: "cone" }] }, words: true },
  versus: { text: "Renting keeps you free to move, but buying builds something of your own.", draw: { kind: "versus", items: [{ t: "Rent", at: "renting" }, { t: "Free to move", at: "free" }, { t: "Buy", at: "buying", side: 1 }, { t: "Your own", at: "own", side: 1 }] } },
  number: { text: "Light needs about eight minutes to come from the sun.", draw: { kind: "number", source: "NASA", items: [{ t: "minutes", v: 8, at: "eight" }] } },
  arabic: { text: "نزرع البذرة ثم نسقيها كل يوم ثم تظهر الزهرة.", draw: { kind: "flow", items: [{ t: "البذرة", at: "البذرة" }, { t: "الماء", at: "نسقيها" }, { t: "الزهرة", at: "الزهرة", key: 1 }] } },
  broken: { text: "This one has a drawing that is not valid, so its words show as they always did.", draw: { kind: "bars", items: [{ t: "a", v: "x", at: "one" }] }, words: true },
}

const port = await freePort(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-check-"))
fs.mkdirSync(out, { recursive: true })
// stands in for AgentX: takes what a drawing that is played with shows, and answers "why?" in a talk when `talk` is set
const told = []
let talk = false
const agentx = http.createServer(async (q, s) => { let b = ""; for await (const d of q) b += d; if (q.url !== "/voice/screen") { s.writeHead(404); return s.end() } told.push(JSON.parse(b)); s.end(JSON.stringify({ talk: talk && told.at(-1).why })) })
await new Promise((r) => agentx.listen(0, "127.0.0.1", r))
const server = spawn(process.execPath, [path.join(import.meta.dirname, "../resources/lumen/live.mjs"), String(port)], { env: { ...process.env, LUMEN_DATA: `${tmp}/data`, LUMEN_VIDEOS: `${tmp}/videos`, LUMEN_APP: "", AGENTX_DAEMON_URL: `http://127.0.0.1:${agentx.address().port}` }, stdio: "ignore" })
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--use-angle=metal", "--enable-gpu", "--window-size=720,405", `--user-data-dir=${tmp}/chrome`, "about:blank"])
// a check that breaks must not leave its browser running, nor its profile (about 160 MB) on the disk
process.on("exit", () => { server.kill(); chrome.kill("SIGKILL"); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {} })
const stop = (code) => { server.kill(); chrome.kill(); setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); process.exit(code) }, 500) }
setTimeout(() => { console.error("TIMEOUT"); stop(2) }, 240000)

const debug = await new Promise((ok) => { let s = ""; chrome.stderr.on("data", (d) => { s += d; const m = s.match(/127\.0\.0\.1:(\d+)/); if (m) ok(m[1]) }) })
let page
while (!page) { await sleep(100); page = (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find((p) => p.type === "page") }
const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map(), errors = []
await new Promise((r) => (ws.onopen = r))
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); waiting.get(d.id)?.(d) }
let n = 0
const cmd = (method, params = {}) => new Promise((ok) => { waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })) })
const ev = async (expression) => { const { result } = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) errors.push(result.exceptionDetails.exception?.description); return result.result.value }
const line = (body) => fetch(`http://127.0.0.1:${port}/line`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ line: 0, ...body }) })

await cmd("Runtime.enable")
await cmd("Page.enable")
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/state`).catch(() => null)); i++) await sleep(50)
await cmd("Page.navigate", { url: `http://127.0.0.1:${port}/` })
for (let i = 0; i < 80 && !(await ev("window.ST?.ready")); i++) await sleep(100)

const report = {}
// the hand, the keys and the talk button, for what can be played with and touched
const pressed = []
const button = http.get(`http://127.0.0.1:${port}/button`, (res) => res.on("data", (d) => { for (const l of String(d).split("\n")) if (l.startsWith("data:")) pressed.push(JSON.parse(l.slice(5))) })).on("error", () => {})
await ev("import('/living.mjs').then((m) => { window.L = m }).then(() => import('/hill.mjs')).then((m) => { window.H = m; return 0 })")
const shoot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
const middle = async (id) => JSON.parse(await ev(`JSON.stringify((() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width, r.height] })())`))
const mouse = (type, [x, y], more = {}) => cmd("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...more })
const click = async (id) => { const p = await middle(id); await mouse("mousePressed", p); await mouse("mouseReleased", p); await sleep(150) }
const key = async (k, code) => { for (const type of ["keyDown", "keyUp"]) await cmd("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }) }
if (!only || only === "pictures") {
for (const [name, s] of Object.entries(SAMPLES).filter(([k]) => which.test(k))) {
  const ms = s.text.length * 20 // about three times as fast as speech
  await line({ talk: name, state: "start", text: s.text, startsAt: Date.now(), ...(s.late ? {} : { draw: s.draw }) })
  if (s.late) { await sleep(s.late); await line({ talk: name, state: "draw", draw: s.draw }) }
  // `looks`: pictures in the middle of a change
  let slept = s.late ?? 0
  for (const [n, t] of (s.looks ?? []).entries()) { await sleep(t - slept); await shoot(`${name}-${n + 1}`); slept = t }
  await sleep(ms - slept - 100)
  await line({ talk: name, state: "end", ms })
  await sleep(800)
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
  const got = JSON.parse(await ev(`JSON.stringify({drawn: run.places.filter(p => p.draw).length, shown: run.places.filter(p => p.draw).flatMap(p => [...p.draw.items, ...p.draw.links ?? []]).filter(q => q.at <= clock).length, text: run.places.flatMap(p => p.lines.flat()).map(w => w.t).join(' '), errs: ST.errs.splice(0)})`))
  report[name] = got
  if (got.text !== s.text) errors.push(`${name}: the words changed`)
  if (s.words ? got.drawn || !got.errs.length : got.drawn !== 1 || got.shown !== (s.all ?? s.draw.items.length + (s.draw.links?.length ?? 0)) || got.errs.length) errors.push(`${name}: ${JSON.stringify(got)}`)
}
// two lines with a pause between them: a part waits for its word in the next line, and so does a drawing sent late
for (const late of [false, true]) {
  const name = late ? "two-lines-late" : "two-lines", draw = { kind: "steps", items: [{ t: "Plant", at: "plant" }, { t: "Water", at: "water" }] }, seen = []
  const look = async () => seen.push(await ev("run.places.filter(p => p.draw).flatMap(p => p.draw.items).filter(q => q.at <= clock).length"))
  await line({ talk: name, state: "start", text: "Plant the seed.", startsAt: Date.now(), ...(late ? {} : { draw }) })
  if (late) { await sleep(300); await line({ talk: name, state: "draw", draw }) }
  await sleep(600)
  await line({ talk: name, state: "end", ms: late ? 900 : 600 })
  await sleep(700)
  await look()
  await line({ talk: name, line: 1, state: "start", text: "Then water it every day.", startsAt: Date.now() })
  await sleep(1400)
  await look()
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
  if (seen.join() !== (late ? "0,2" : "1,2")) errors.push(`${name}: parts shown ${seen}`)
}
// a line's end arrives while it is still heard: the wait for another line starts after its sound, and a cut ends it
await ev("window.waits = new Map(); const set = setTimeout, clear = clearTimeout; window.setTimeout = (f, ms) => { const id = set(f, ms); if (ms >= 6000) waits.set(id, ms); return id }; window.clearTimeout = (id) => { waits.delete(id); clear(id) }; 0")
const waits = async () => JSON.parse(await ev("JSON.stringify([...waits.values()])"))
await line({ talk: "timer", state: "start", text: "Plant the seed.", startsAt: Date.now() })
await line({ talk: "timer", state: "end", ms: 5000 })
await sleep(200)
const open = await waits()
await line({ talk: "timer", state: "cut" })
await sleep(200)
const left = await waits()
if (!open.some((ms) => ms > 10000) || left.some((ms) => ms > 10000)) errors.push(`timer: ${open} then ${left}`)
}
if (!only || only === "living") {
// the ball on a hill (#3980): a guess drawn by mouse, finger and keys, the real path beside it, the hill changed while it rolls, and "why?"
const LIVING = { kind: "live", model: "hill", example: true, set: { height: 1.2 }, ask: "Draw where the ball will land", items: [{ part: "hill", t: "Hill", at: "hill" }, { part: "ball", t: "Ball", at: "ball" }] }
const begin = async (name) => { await line({ talk: name, state: "start", text: "Here is a hill with a ball on top.", startsAt: Date.now(), draw: LIVING }); await sleep(900); await line({ talk: name, state: "end", ms: 900 }); await sleep(1100) }
const hill = async () => JSON.parse(await ev("JSON.stringify((() => { const d = L.on(); if (!d) return null; const h = d.e.hill; return { ...h.now(), gap: h.gap, points: h.guess.length, before: h.before.length, came: d.e.came, says: document.querySelector('#play1 p').textContent, why: !document.getElementById('why').hidden, roll: !document.getElementById('roll').hidden, errs: ST.errs.slice() } })())"))
const spot = async (x, y) => JSON.parse(await ev(`JSON.stringify(L.between(L.on().h).out(...H.toBox(${x}, ${y})))`))
const arc = (to) => Array.from({ length: 12 }, (_, i) => [to * (i + 1) / 12, 1.6 * (1 - ((i + 1) / 12) ** 2)])
const stroke = async (to, n = 12) => { await mouse("mousePressed", await spot(0.02, 1.6)); for (const p of arc(to).slice(0, n)) { await mouse("mouseMoved", await spot(...p)); await sleep(12) } await mouse("mouseReleased", await spot(...arc(to)[n - 1])); await sleep(60) }
const landed = async () => { for (let i = 0; i < 80; i++) { const h = await hill(); if (h?.phase === "done") return h; await sleep(100) } return hill() }
const want = (what, ok, got) => { report[`living: ${what}`] = ok ? "ok" : got; if (!ok) errors.push(`living, ${what}: ${JSON.stringify(got)}`) }
const talkOver = async (name) => { await line({ talk: name, state: "cut" }); await ev("looks('orb'); looks('window'); 0"); await sleep(200) }

await begin("hill-mouse")
let h = await hill()
want("waits for a guess", h?.phase === "guess" && h.came && !h.why && !h.roll, h)
await shoot("living-1-guess")
await sleep(2500)
want("stays while it waits", (await hill())?.phase === "guess", await hill())
await stroke(3, 5)
h = await hill()
want("a line that stops in the air is not a guess", h.phase === "guess" && h.says === "Draw on, down to the ground", h)
await stroke(2)
h = await hill()
want("the ball rolls once the guess is down", h.phase === "roll" && Math.abs(h.guess - 2) < 0.1, h)
await sleep(700)
const slow = await hill(), g = await middle("grip"), to = await ev("(() => { const d = L.on(), b = L.between(d.h), H0 = d.e.hill.height; d.e.hill.height = 2; const p = b.out(...H.grip(d.e.hill)); d.e.hill.height = H0; return p[1] })()")
await mouse("mousePressed", g)
for (let i = 1; i <= 6; i++) { await mouse("mouseMoved", [g[0], g[1] + (to - g[1]) * i / 6]); await sleep(12) }
const steep = await hill()
await shoot("living-2-steeper")
await mouse("mouseReleased", [g[0], to])
want("the hill is pulled up while the ball rolls", steep.phase === "roll" && steep.height > 1.8 && steep.slope > slow.slope, [slow, steep])
await click("why")
h = await hill()
await sleep(250)
want("why? stops the ball and asks", h.held && pressed.at(-1)?.why === true && /rolling down|falling/.test(pressed.at(-1).moment), [h, pressed.at(-1)])
want("the talk hears it too", told.some((t) => t.why && t.text === pressed.at(-1)?.moment), told.at(-1))
await shoot("living-3-why")
const still = await hill()
await sleep(400)
want("it stays where it was", (await hill()).x === still.x, still)
// the answer comes as a line of its own, long after, with no drawing: the hill stays
await sleep(6500)
await line({ talk: "hill-answer", state: "start", text: "It is on the steepest part, so it gains speed fastest here.", startsAt: Date.now() })
await sleep(700)
h = await hill()
want("it stays for the answer", h?.held && h.x === still.x, h)
await shoot("living-4-answer")
await line({ talk: "hill-answer", state: "end", ms: 1200 })
await click("roll")
h = await landed()
want("the gap is shown", h.phase === "done" && Math.abs(h.gap) > 0.05 && /m (further|less far) than you guessed/.test(h.says) && h.why && h.roll, h)
await shoot("living-5-gap")
talk = true; pressed.length = 0
await click("why")
await sleep(200)
want("an open talk answers, not the orb too", told.at(-1)?.why && /has landed/.test(told.at(-1).text) && !pressed.some((p) => p.why), [told.at(-1), pressed])
talk = false
await click("roll")
want("roll again keeps the guess", (await hill()).phase === "roll" && Math.abs((await hill()).guess - 2) < 0.1, await hill())
await landed()
await ev("looks('orb'); 0")
await sleep(300)
want("the agent hears that it is gone", told.at(-1)?.text === "", told.at(-1))
await talkOver("hill-mouse")

// a finger, in a small window
await cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 300, deviceScaleFactor: 2, mobile: false })
await cmd("Emulation.setTouchEmulationEnabled", { enabled: true })
await begin("hill-finger")
const touch = (type, p) => cmd("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] })
await shoot("living-6-small")
await touch("touchStart", await spot(0.02, 1.6))
for (const p of arc(2)) { await touch("touchMove", await spot(...p)); await sleep(12) }
await touch("touchEnd")
await sleep(100)
h = await hill()
want("a finger draws the guess", h?.phase === "roll" && Math.abs(h.guess - 2) < 0.15, h)
const size = await middle("grip"), box = await middle("play1")
want("the handle is large enough for a finger, and all is inside the window", size[2] >= 44 && size[3] >= 44 && box[0] - box[2] / 2 >= 0 && box[0] + box[2] / 2 <= 390 && box[1] - box[3] / 2 >= 0, [size, box])
await touch("touchStart", size)
for (let i = 1; i <= 5; i++) { await touch("touchMove", [size[0], size[1] + i * 5]); await sleep(12) }
await touch("touchEnd")
want("a finger pulls the hill down", (await hill()).height < 1.15, await hill())
await landed()
await shoot("living-7-small-gap")
await cmd("Emulation.setTouchEmulationEnabled", { enabled: false })
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
await talkOver("hill-finger")

// keys only, and no movement for a person who asked for none
await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
await begin("hill-keys")
await ev("document.querySelector('#play1 input').focus(); 0")
for (let i = 0; i < 4; i++) await key("ArrowRight", 39)
h = await hill()
want("the arrow keys set a guess", h.phase === "guess" && h.guess > 0, h)
await key("Enter", 13)
await sleep(100)
h = await hill()
want("with reduced motion the result is there at once", h.phase === "done" && h.gap != null, h)
want("the keys stay beside the drawing", await ev("document.getElementById('play1').contains(document.activeElement) && document.activeElement.offsetParent !== null || document.activeElement.parentElement?.id === 'play1'"), await ev("document.activeElement.outerHTML"))
await shoot("living-8-reduced")
await ev("document.querySelector('#grip input').focus(); 0")
for (let i = 0; i < 3; i++) await key("ArrowUp", 38)
h = await hill()
want("the arrow keys raise the hill", h.phase === "ready" && Math.abs(h.height - 1.5) < 0.05 && h.roll, h)
await shoot("living-9-ready")
await cmd("Emulation.setEmulatedMedia", { features: [] })
const errs = await ev("JSON.stringify(ST.errs.splice(0))")
if (errs !== "[]") errors.push(`living: ${errs}`)
}
if (!only || only === "turning") {
// a solid turned by hand (#3988): mouse and finger, a tap and a circle that still choose, and a person who wants no movement
await ev("import('/parts.mjs').then((m) => { window.P = m; return 0 })")
const want = (what, ok, got) => { report[`turning: ${what}`] = ok ? "ok" : got; if (!ok) errors.push(`turning, ${what}: ${JSON.stringify(got)}`) }
const s = SAMPLES.solidcube, say = async (name) => { const ms = s.text.length * 20; await line({ talk: name, state: "start", text: s.text, startsAt: Date.now(), draw: s.draw }); await sleep(ms); await line({ talk: name, state: "end", ms }); await sleep(700) }
const over = async (name) => { await line({ talk: name, state: "cut" }); await ev("looks('orb'); looks('window'); 0"); await sleep(200) }
const now = async () => JSON.parse(await ev(`JSON.stringify((() => { const i = PH.findLastIndex((h, i) => h.fig && run.places[i].draw), O = PH[i].fig, out = L.between(PH[i]).out, B = O.body, mid = [0, 1].map((j) => B.reduce((n, p) => n + p[j], 0) / B.length); O.turn(clock)
  return { view: { ...SOLID.view(run.places[i].draw) }, mid: out(...mid), left: Math.min(...B.map((p) => out(...p)[0])), top: Math.min(...B.map((p) => out(...p)[1])), right: Math.max(...B.map((p) => out(...p)[0])), low: Math.max(...B.map((p) => out(...p)[1])), body: JSON.stringify(B), tag: document.getElementById('tag').hidden ? '' : document.getElementById('tag').textContent } })())`))
await say("turn-mouse")
let was = await now()
await mouse("mouseMoved", was.mid, { button: "none", buttons: 0 })
want("the hand is open over the body", await ev("document.getElementById('c').style.cursor") === "grab", await ev("document.getElementById('c').style.cursor"))
const drag = async (from, [dx, dy]) => { await mouse("mousePressed", from); for (let i = 1; i <= 8; i++) { await mouse("mouseMoved", [from[0] + dx * i / 8, from[1] + dy * i / 8]); await sleep(8) } await mouse("mouseReleased", [from[0] + dx, from[1] + dy]); await sleep(200) }
await drag(was.mid, [70, 30])
let is = await now()
want("a mouse turns and tips it, chooses nothing, and it then stands still", is.view.still && is.view.tilt > was.view.tilt + 0.05 && is.body !== was.body && !is.tag && (await now()).body === is.body, [was.view, is.view, is.tag])
await shoot("turned-1-mouse")
await drag(is.mid, [0, -900]); is = await now()
want("it does not tip over", is.view.tilt === 0, is.view)
await drag(is.mid, [0, 60]); is = await now()
await mouse("mousePressed", [is.mid[0], is.top + 14]); await mouse("mouseReleased", [is.mid[0], is.top + 14]); await sleep(300)
let g = await now()
want("a tap on the body chooses the part there and turns nothing", /Face/.test(g.tag) && g.body === is.body, [g.tag, is.view, g.view])
await key("Escape", 27); await sleep(200)
const ring = Array.from({ length: 33 }, (_, i) => [(is.left + is.right) / 2 + (is.right - is.left) * 0.72 * Math.cos(i * Math.PI / 16), Math.max(3, (is.top + is.low) / 2 + (is.low - is.top) * 0.72 * Math.sin(i * Math.PI / 16))])
await mouse("mousePressed", ring[0]); for (const p of ring) { await mouse("mouseMoved", p); await sleep(8) } await mouse("mouseReleased", ring.at(-1)); await sleep(300)
g = await now()
want("a circle from beside it still chooses", !!g.tag && g.body === is.body, [g.tag, g.view])
await over("turn-mouse")
await cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 300, deviceScaleFactor: 2, mobile: false })
await cmd("Emulation.setTouchEmulationEnabled", { enabled: true })
await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
await say("turn-finger")
was = await now()
want("who wants no movement sees it stand still", was.view.still && (await sleep(300), await now()).body === was.body, was.view)
const touch = (type, p) => cmd("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] })
await touch("touchStart", was.mid); for (let i = 1; i <= 8; i++) { await touch("touchMove", [was.mid[0] + i * 6, was.mid[1]]); await sleep(8) } await touch("touchEnd"); await sleep(200)
is = await now()
want("a finger turns it in a small window", is.view.turn !== was.view.turn && is.body !== was.body && is.left >= 0 && is.right <= 390, [was.view, is.view])
await shoot("turned-2-finger")
await cmd("Emulation.setTouchEmulationEnabled", { enabled: false })
await cmd("Emulation.setEmulatedMedia", { features: [] })
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
await over("turn-finger")
}
if (!only || only === "picks" || only === "finger") {
// the parts of a drawing (#3993): touched, circled and chosen by keys in a talk and in a kept answer, and the agent pointing back
pressed.length = told.length = 0
talk = false
await ev("import('/parts.mjs').then((m) => { window.P = m; return 0 })")
const want = (what, ok, got) => { report[`picks: ${what}`] = ok ? "ok" : got; if (!ok) errors.push(`picks, ${what}: ${JSON.stringify(got)}`) }
const say = async (name, s, more = {}) => { const ms = s.text.length * 20; await line({ talk: name, state: "start", text: s.text, startsAt: Date.now(), draw: s.draw, ...more }); await sleep(ms); await line({ talk: name, state: "end", ms, ...more }); await sleep(700) }
const over = async (name) => { await line({ talk: name, state: "cut" }); await ev("looks('orb'); looks('window'); 0"); await sleep(200) }
/** Where a part is on the screen: its middle, and its corners. */
const where = async (id, x) => JSON.parse(await ev(`JSON.stringify((() => { const i = PH.findLastIndex((h, i) => h.fig && run.places[i].draw), b = boxAround(PH[i].fig, run.places[i].draw, [${JSON.stringify({ id, x })}]), out = L.between(PH[i]).out; return { at: out((b[0] + b[2]) / 2, (b[1] + b[3]) / 2), box: [...out(b[0], b[1]), ...out(b[2], b[3])] } })())`))
const ids = async () => JSON.parse(await ev("JSON.stringify(P.partsOf(run.places.findLast((p) => p.draw).draw).filter((p) => !p.hidden && !p.gone).map((p) => p.id))"))
const tag = async () => JSON.parse(await ev("JSON.stringify((() => { const g = document.getElementById('tag'), r = g.getBoundingClientRect(); return { up: !g.hidden, says: g.textContent.replace('Explain', '').trim(), ask: !g.querySelector('button').hidden, box: [r.left, r.top, r.right, r.bottom], lit: LIT.u } })())"))
const tap = async (p) => { await mouse("mousePressed", p); await mouse("mouseReleased", p); await sleep(400) }
let innerW = 720
/** A loop around a box on the screen, inside the window. */
const loop = ([l, t, r, b], more = 14) => { const c = [(l + r) / 2, (t + b) / 2], w = (Math.abs(r - l) / 2 + more) * 1.42, h = (Math.abs(b - t) / 2 + more) * 1.42; return Array.from({ length: 33 }, (_, i) => [Math.max(2, Math.min(innerW - 2, c[0] + w * Math.cos(i * Math.PI / 16))), c[1] + h * Math.sin(i * Math.PI / 16)]) }
const circle = async (pts) => { await mouse("mousePressed", pts[0]); for (const p of pts) { await mouse("mouseMoved", p); await sleep(8) } await mouse("mouseReleased", pts.at(-1)); await sleep(400) }
const apart = (a, b) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]

const wine = { text: "Red wine rests six years, white wine two, and a sweet wine rests forty.", draw: { kind: "bars", example: true, items: [{ t: "Red", v: 6, at: "red" }, { t: "White", v: 2, at: "white" }, { t: "Sweet", v: 40, at: "sweet" }] } }
let [red, white, sweet] = [], w, g
if (only !== "finger") {
await say("pick-bars", wine)
;[red, white, sweet] = await ids()
w = await where(sweet)
await tap(w.at)
for (let i = 0; i < 40 && !((g = await tag()).lit === 1 && told.length); i++) await sleep(50) // on a busy computer it comes later
want("a touched bar says its name and value", g.up && /Sweet/.test(g.says) && /40/.test(g.says) && g.lit === 1, g)
want("the agent hears which one", /Sweet/.test(told.at(-1)?.text) && /40/.test(told.at(-1)?.text) && /example/i.test(told.at(-1)?.text) && !told.at(-1)?.why, told.at(-1))
await shoot("picks-1-bar")
await sleep(5000)
want("it stays while they think", (await tag()).up, await tag())
await tap(await ev("(() => { const r = document.querySelector('#tag button').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()"))
for (let i = 0; i < 40 && !(told.at(-1)?.why && pressed.at(-1)?.why); i++) await sleep(50) // on a busy computer it comes later
want("Explain asks about the part", told.at(-1)?.why === true && told.at(-1).part === true && pressed.at(-1)?.why === true && pressed.at(-1).part === true && /Sweet/.test(pressed.at(-1).moment), [told.at(-1), pressed.at(-1)])
const a1 = (await where(red)).box, a2 = (await where(white)).box
await circle(loop([Math.min(a1[0], a2[0]), Math.min(a1[1], a2[1]), Math.max(a1[2], a2[2]), Math.max(a1[3], a2[3])], 6))
g = await tag()
want("a circle takes what is inside, and nothing else", g.up && /^2 parts/.test(g.says) && /Red 6/.test(g.says) && /White 2/.test(g.says) && !/Sweet/.test(g.says) && !/Sweet/.test(told.at(-1).text.split("Also on it")[0]), [g, told.at(-1)])
await shoot("picks-2-circle")
await ev("document.activeElement?.blur(); 0")
await key("Escape", 27)
await sleep(400)
want("Escape lets go", !(await tag()).up && told.at(-1).text === "", [await tag(), told.at(-1)])
const before = told.length
for (const k of ["ArrowDown", "ArrowDown"]) await key(k, 40)
await sleep(600)
g = await tag()
want("the keys choose, and only the last one is told", /White/.test(g.says) && told.length === before + 1 && /White/.test(told.at(-1).text), [g, told.slice(before)])
await key("Enter", 13)
await sleep(200)
want("Enter asks", told.at(-1).why === true && /White/.test(told.at(-1).text), told.at(-1))
// the next line of the talk, with no drawing: what is chosen stays; then the agent points at another part of the same drawing
await line({ talk: "pick-bars", line: 1, state: "start", text: "It rests so short because it is light.", startsAt: Date.now() })
await sleep(500)
want("it stays for the answer", (await tag()).up, await tag())
await line({ talk: "pick-bars", line: 1, state: "end", ms: 700 })
await sleep(400)
await line({ talk: "pick-bars", line: 2, state: "start", text: "Now look at the sweet one, it is far longer.", startsAt: Date.now(), draw: { kind: "same", marks: [{ circle: "Sweet", at: "sweet" }] } })
await sleep(60)
const seen = await ev("run.places.findLast((p) => p.draw).draw.items.every((q) => q.at <= clock)")
want("the same drawing does not build up again", seen, seen)
await line({ talk: "pick-bars", line: 2, state: "end", ms: 900 })
await sleep(1300)
g = await tag()
want("the agent's own circle takes over", !g.up && !g.lit, g)
await shoot("picks-3-agent")
await tap((await where(red)).at)
g = await tag()
want("and a hand takes it back, by the same names", g.up && /Red/.test(g.says) && /Red/.test(told.at(-1).text), [g, told.at(-1)])
// an answer after a pause: the touched drawing is still there, whole, and the agent can circle on it
await sleep(8000)
await line({ talk: "pick-bars", line: 3, state: "start", text: "The red one needs its time, and the white one does not.", startsAt: Date.now() })
await sleep(300)
const kept = JSON.parse(await ev("JSON.stringify({ lines: live.lines.length, all: run.places[0].draw?.items.every((q) => q.at <= clock) })"))
want("an answer after a pause keeps what was touched", kept.lines === 1 && kept.all && /Red/.test((await tag()).says) && (await tag()).up, [kept, await tag()])
await line({ talk: "pick-bars", line: 3, state: "draw", draw: { kind: "same", marks: [{ circle: "White", at: "white" }] } })
await line({ talk: "pick-bars", line: 3, state: "end", ms: 1100 })
await sleep(1500)
want("and the agent circles on that one", await ev("run.places[0].draw?.marks?.length === 1 && run.places[0].draw.marks[0].at <= clock && ST.errs.length === 0") && !(await tag()).up, [await ev("JSON.stringify([run.places.map((p) => p.draw?.marks), ST.errs])"), await tag()])
await shoot("picks-3b-after-pause")
await tap((await where(red)).at)
// a press on empty paper belongs to the window
const empty = await ev("(() => { window.took = null; addEventListener('mousedown', (e) => { took = e.defaultPrevented }, { once: true }); return 1 })()")
await mouse("mousePressed", [4, 60]); await mouse("mouseReleased", [4, 60])
want("empty paper still moves the window", empty && (await ev("took")) === false, await ev("took"))
await over("pick-bars")
want("nothing is left when it goes", !(await tag()).up && told.at(-1).text === "", [await tag(), told.at(-1)])

// a place on a curve, and along it with the keys
await say("pick-curve", SAMPLES.grapharea)
const curve = (await ids())[0]
w = await where(curve, 2)
await tap(w.at)
g = await tag()
want("a place on a curve has its value", /Bow/.test(g.says) && /4/.test(g.says) && /Metres/.test(told.at(-1).text), [g, told.at(-1)])
await shoot("picks-4-curve")
await key("ArrowRight", 39)
await sleep(500)
const g2 = await tag()
want("the right arrow goes along the curve", g2.up && g2.says !== g.says && /Bow/.test(g2.says), [g, g2])
await over("pick-curve")

// every kind that has parts on the canvas (a card is a part of the page: see `cards`): each can be touched, its tag is inside the window and beside what is lit
for (const name of ["flow", "versus", "number", "code", "math", "varytable", "graphstudy", "arabic", "grapharabic", "matharabic", "codearabic", "classorder", "classself", "classarabic", "sequencelogin", "sequencearabic", "mind", "mindarabic", "changemind", "changeclass", "solidsphere", "solidcone", "solidcube", "solidarabic"].filter((k) => which.test(k))) {
  await say(`pick-${name}`, SAMPLES[name])
  const all = await ids(), bad = []
  for (const id of all) {
    w = await where(id)
    await ev("dirty = true; 0")
    await key("ArrowDown", 40)
    await sleep(330)
    g = await tag()
    if (!g.up || !g.says || g.box[0] < 0 || g.box[1] < 0 || g.box[2] > 720 || g.box[3] > 405) bad.push([id, g])
  }
  want(`${name}: every part by keys`, all.length && !bad.length, bad)
  await key("Escape", 27)
  // the tag of the last part fades away first: until then it can lie over the place
  await sleep(300)
  await tap((await where(all[0])).at)
  want(`${name}: the first part by hand`, (await tag()).up && told.at(-1).text, [await tag(), (await where(all[0]))])
  // the light must be on top: a part of code sits on a dark panel
  if (/^(code|math)/.test(name)) {
    const b = (await where(all[0])).box, colour = () => ev(`JSON.stringify((() => { const k = document.getElementById('c'), r = k.getBoundingClientRect(), at = (v, a, n, m) => Math.round((v - a) * m / n); return [...k.getContext('2d').getImageData(at(${Math.min(b[0], b[2]) + 4}, r.left, r.width, k.width), at(${(b[1] + b[3]) / 2}, r.top, r.height, k.height), 1, 1).data] })())`)
    const on = JSON.parse(await colour())
    await key("Escape", 27); await sleep(500)
    const off = JSON.parse(await colour())
    want(`${name}: the chosen line is seen to be lit`, on.some((v, i) => Math.abs(v - off[i]) > 12), [on, off])
    await tap((await where(all[0])).at)
  }
  await shoot(`picks-kind-${name}`)
  await over(`pick-${name}`)
}

// a diagram that the agent changes in a later line (#3995): the one on the screen glides into its next state, or is there at once for a person who wants no movement
if (which.test("changelive")) for (const calm of [false, true]) {
  await cmd("Emulation.setEmulatedMedia", { features: calm ? [{ name: "prefers-reduced-motion", value: "reduce" }] : [] })
  const t = `pick-live-${calm}`, how = calm ? "with no movement" : "gliding"
  await say(t, { text: "The plan has food, work and money.", draw: { kind: "diagram", type: "mind", items: [{ id: "p", t: "Plan", at: "plan" }, { id: "f", t: "Food", closed: true, at: "food" }, { id: "w", t: "Work", at: "work" }, { id: "m", t: "Money", at: "money" }, { t: "Apples", in: "f", at: "food" }, { t: "Bread", in: "f", at: "food" }] } })
  const before = await ids()
  await tap((await where(before[1])).at)
  want(`a closed branch says it is closed, ${how}`, /Food/.test((await tag()).says) && (await tag()).up, await tag())
  await line({ talk: t, line: 1, state: "start", text: "Now we open food and then add milk to it.", startsAt: Date.now(), draw: { kind: "same", change: [{ open: "Food", at: "open" }, { add: { t: "Milk", in: "Food" }, at: "milk" }, { remove: "Cinema", at: "it" }] } })
  await sleep(60)
  want(`the same diagram is there at once, ${how}`, await ev("run.places.findLast((p) => p.draw).draw.items.slice(0, 4).every((q) => q.at <= clock)"), await ids())
  const xs = []
  for (let i = 0; i < 70; i++) { const at = (await where(before[2])).at; if (!xs.length || Math.hypot(at[0] - xs.at(-1)[0], at[1] - xs.at(-1)[1]) > 2) xs.push(at.map(Math.round)); await sleep(16) }
  await line({ talk: t, line: 1, state: "end", ms: 1400 })
  await sleep(1500)
  const after = await ids(), own = xs.filter((p) => Math.abs(p[1] - xs.at(-1)[1]) <= 1), step = Math.max(...own.slice(1).map((p, i) => Math.abs(p[0] - own[i][0]))) // not the way the whole picture comes in
  want(`what stays moves to its new place, ${how}`, calm ? step >= 25 : step < 25 && own.length > 4, xs)
  want(`the new parts are there and the others keep their ids, ${how}`, after.length === before.length + 3 && before.every((id) => after.includes(id)), [before, after])
  const left = JSON.parse(await ev("JSON.stringify([...live.left ?? []])"))
  want(`a change that cannot be made is left out, and its reason is said once, ${how}`, left.length === 1 && /Cinema/.test(left[0]), left)
  await tap((await where(after.at(-1))).at)
  want(`an added part is touched by its name, ${how}`, /Milk/.test((await tag()).says) && /Milk/.test(told.at(-1).text), [await tag(), told.at(-1)])
  await shoot(`picks-live-${calm ? "calm" : "glide"}`)
  await over(t)
}
await cmd("Emulation.setEmulatedMedia", { features: [] })
}
// a finger in a small window, and a person who wants no movement
await cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 300, deviceScaleFactor: 2, mobile: false })
await cmd("Emulation.setTouchEmulationEnabled", { enabled: true })
await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
innerW = 390
await say("pick-finger", wine)
;[red, white, sweet] = await ids()
const touch = (type, p) => cmd("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] })
w = await where(white)
await touch("touchStart", [w.at[0] + 4, w.at[1] + 4]); await touch("touchEnd")
// the first frame that shows the tag has the whole light: nothing fades in
for (let i = 0; i < 100 && !(g = await tag()).up; i++) await sleep(10)
want("a finger near a small bar takes it, lit at once", g.up && /White/.test(g.says) && g.lit === 1, g)
const button2 = await middle("tag")
want("the tag is inside a small window", g.box[0] >= 0 && g.box[2] <= 390 && g.box[1] >= 0 && g.box[3] <= 300, [g, button2])
const pts = loop((await where(sweet)).box, 4)
await touch("touchStart", pts[0]); for (const p of pts) { await touch("touchMove", p); await sleep(8) } await touch("touchEnd")
await sleep(150)
g = await tag()
want("a finger circles", g.up && /Sweet/.test(g.says), g)
await shoot("picks-5-finger")
await cmd("Emulation.setTouchEmulationEnabled", { enabled: false })
await cmd("Emulation.setEmulatedMedia", { features: [] })
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
await over("pick-finger")
want("no errors on the page", (await ev("ST.errs.length")) === 0, await ev("JSON.stringify(ST.errs.splice(0))"))
}
if (!only || only === "counts") {
// what happened to a drawing is kept: seen once, put away while it still has words to come, nothing when it is put away after them
const counted = async () => (await (await fetch(`http://127.0.0.1:${port}/drawn`)).json()).kinds.ring ?? { shown: 0, closed: 0 }
const putAway = async (talk, ms, wait) => {
  await line({ talk, state: "start", text: "Rain fills the river and the river makes a cloud.", startsAt: Date.now(), draw: { kind: "ring", items: [{ t: "Rain", at: "rain" }, { t: "River", at: "river" }, { t: "Cloud", at: "cloud" }] } })
  await line({ talk, state: "end", ms })
  await sleep(wait)
  await ev("looks('orb'); looks('window'); 0")
  await sleep(150)
  return counted()
}
const before = await counted(), early = await putAway("away-early", 3000, 1500), late = await putAway("away-late", 800, 2200)
const kept = [early.shown - before.shown, early.closed - before.closed, late.shown - early.shown, late.closed - early.closed].join()
if (kept !== "1,1,1,0") errors.push(`kept: ${kept}`)
// two drawings of one talk, the second one's words said first: when the other one opens, it still counts
const log = () => fs.readFileSync(`${tmp}/data/drawn.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((o) => `${o.did} ${o.kind}`)
let from = log().length
/** What was counted since the last look. */
const counts = async (name, want) => { await sleep(150); const got = log().slice(from).sort().join(); from = log().length; if (got !== want) errors.push(`count, ${name}: ${got || "nothing"}, not ${want || "nothing"}`) }
await line({ talk: "swapped", state: "start", text: "Rain fills the river.", startsAt: Date.now(), draw: [{ kind: "steps", items: [{ t: "Plant", at: "plant" }, { t: "Water", at: "water" }] }, { kind: "ring", items: [{ t: "Rain", at: "rain" }, { t: "Fills", at: "fills" }, { t: "River", at: "river" }] }] })
await sleep(300)
await line({ talk: "swapped", state: "end", ms: 1500 })
await sleep(900)
await line({ talk: "swapped", line: 1, state: "start", text: "Plant the seed. Then water it every day.", startsAt: Date.now() + 700 })
await line({ talk: "swapped", line: 1, state: "end", ms: 1500 })
await sleep(2600)
await counts("a live talk", "shown ring,shown steps")

// a recorded answer: six silent seconds, steps in the first half, a cycle in the second, and the same with a photo at its end
const rate = 8000, wav = Buffer.alloc(44 + rate * 6, 128)
wav.write("RIFF", 0); wav.writeUInt32LE(36 + rate * 6, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(rate * 6, 40)
const set = await ev("run.places[0].set"), ID = "rplcount001", OTHER = "rplcount002", PHOTO = "rplcount003"
const place = (kind, names, at, to, more = {}) => ({ move: "plain", set, lines: [names.map((t, i) => ({ t, at: at + i * 0.5, to: i === names.length - 1 ? to : at + i * 0.5 + 0.4 }))], draw: { kind, items: names.map((t, i) => ({ t, at: at + i * 0.5, ...more })) } })
const first = () => place("steps", ["Plant", "Water", "Wait"], 0.2, 2.8), second = () => place("ring", ["Rain", "River", "Cloud"], 3, 5.6)
for (const dir of ["runs", "audio", "media"]) fs.mkdirSync(`${tmp}/data/${dir}`, { recursive: true })
fs.writeFileSync(`${tmp}/data/media/${PHOTO}-0.png`, Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
const keep = (id, places) => { fs.writeFileSync(`${tmp}/data/runs/${id}.json`, JSON.stringify({ id, agent: "a", question: "q", places })); fs.writeFileSync(`${tmp}/data/audio/${id}.m4a`, wav) }
keep(ID, [first(), second()])
keep(OTHER, [place("tree", ["Trunk", "Branch", "Leaf"], 0.2, 5.6)])
keep(PHOTO, [first(), place("gallery", ["Garden"], 3, 5.6, { url: `/media/${PHOTO}-0.png`, ratio: 1.78 })])
// played one and a half times as fast, to its end
const play = (id) => ev(`load("${id}", false).then(() => { a.defaultPlaybackRate = a.playbackRate = 1.5; return start() }).then(() => 0)`)
const ended = async (and = "") => { for (let i = 0; i < 120 && !(await ev(`a.ended${and}`)); i++) await sleep(100) }
const at = (t) => ev(`$('seek').value = ${t}; $('seek').oninput({ target: { value: ${t} } }); $('seek').onchange({ target: { value: ${t} } }); 0`)
await play(ID)
await ended()
await counts("played to its end", "shown ring,shown steps")
await ev("$('play').click(); 0")
await sleep(300)
await ended()
await counts("Play again", "replayed ring,replayed steps")
for (const t of [5.9, 5.7, 5.5, 5.3, 5.1]) await at(t)
await counts("five key presses on the track", "")
await at(3.1)
await ev("$('play').click(); 0")
await ended()
await counts("played from there", "replayed ring")
await play(ID)
await sleep(700)
await ev("a.pause(); looks('orb'); looks('window'); 0")
await counts("closed while paused", "closed steps,shown steps")
await ev("change({ place: 0, item: 0, t: 'Sow' })")
await counts("a corrected word", "")
await ev("change({ place: 0, kind: 'flow' })")
await counts("another kind of drawing", "changed steps")
// the next answer opens before the question is answered
await ev(`{ const real = window.fetch; window.fetch = async (u, o) => { if (u !== '/ask') return real(u, o); await load("${OTHER}", false); return new Response('{"ok":true}') } } 0`)
await play(ID)
await ended()
await ev("tell({ again: true, place: 1 })")
await counts("another explanation of one part", "changed ring,shown flow,shown ring")
await play(ID)
await ended()
await ev("tell({ again: true })")
await counts("another explanation of it all", "changed flow,changed ring,shown flow,shown ring")
await play(PHOTO)
await ended(" && poster")
await ev("start().then(() => 0)")
await sleep(300)
await ended()
await counts("Play again with a photo", "replayed gallery,replayed steps,shown gallery,shown steps")
errors.push(...JSON.parse(await ev("JSON.stringify(ST.errs.splice(0))")))
}

if (!only || only === "cards") {
// a card opens into more detail and turns over (#4012), by mouse, by keys and by the agent's marks; only the speech bubble asks anybody
const want = (what, ok, got) => { report[`cards: ${what}`] = ok ? "ok" : got; if (!ok) errors.push(`cards, ${what}: ${JSON.stringify(got)}`) }
const theme = (value, motion = "no-preference") => cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }, { name: "prefers-reduced-motion", value: motion }] })
const card = async () => JSON.parse(await ev(`JSON.stringify((() => { const E = document.getElementById('deck'), f = E.querySelector('.face:not([inert])'), r = E.getBoundingClientRect(); return { hidden: E.hidden, over: E.classList.contains('over'), path: [...f.querySelectorAll('.path > :not(svg)')].map((e) => e.textContent), rows: [...f.querySelectorAll('.row')].map((e) => e.querySelector('.k').textContent + ': ' + e.querySelector('.v').textContent), lit: [...E.querySelectorAll('.row.lit')].map((e) => e.dataset.id), focus: document.activeElement?.textContent || document.activeElement?.title, scrolls: [...f.querySelectorAll('.rows')].some((e) => e.scrollHeight > e.clientHeight + 1), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, names: [...E.querySelectorAll('button')].every((b) => (b.ariaLabel || b.textContent).trim()) } })())`))
const at = async (find) => JSON.parse(await ev(`JSON.stringify((() => { const r = document.querySelector('#deck .face:not([inert]) ${find}')?.getBoundingClientRect(); return r ? [r.x + r.width / 2, r.y + r.height / 2] : [0, 0] })())`))
const tap = async (find) => { const p = await at(find); await mouse("mousePressed", p); await mouse("mouseReleased", p); await sleep(400) }
const begin = async (name, draw) => { await line({ talk: name, state: "start", text: SAMPLES[name.replace(/-.*/, "")].text, startsAt: Date.now(), draw }); await sleep(2600) }
const over = (name) => line({ talk: name, state: "cut" })
const asked = () => told.filter((t) => t.why).length

for (const mode of ["light", "dark"]) {
  await theme(mode)
  const name = `changegitlab-${mode}`, before = asked()
  await begin(name, SAMPLES.changegitlab.draw)
  let c = await card()
  want(`${mode}: the front, whole`, !c.hidden && !c.over && c.inside && !c.scrolls && c.names && c.rows[0].startsWith("Checks:"), c)
  await shoot(`card-${mode}-front`)
  await tap(".row .main")
  c = await card()
  want(`${mode}: the arrow opens one level down`, c.path.length === 2 && c.rows[0].startsWith("Failed:"), c)
  await shoot(`card-${mode}-down`)
  await tap(".turn")
  c = await card()
  want(`${mode}: the round button turns it over`, c.over && c.rows[0].startsWith("Project:"), c)
  await shoot(`card-${mode}-back`)
  await key("Escape", 27); await sleep(100)
  want(`${mode}: Esc turns it back, still one level down`, !(await card()).over && (await card()).path.length === 2, await card())
  await key("Escape", 27); await sleep(100)
  c = await card()
  want(`${mode}: Esc goes up, to the row it came from`, !c.path.length && c.focus.startsWith("Checks"), c)
  await key("ArrowDown", 40)
  want(`${mode}: down goes to the next row`, (await card()).focus === "Ask about Changes", await card())
  await key("ArrowUp", 38); await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 }); await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); await sleep(100)
  want(`${mode}: Enter opens the row`, (await card()).path.length === 2, await card())
  want(`${mode}: none of it asked anybody`, asked() === before, [before, told, pressed])
  await tap(".bubble"); await sleep(300)
  want(`${mode}: the speech bubble asks about its row`, asked() > before && told.at(-1).text.includes('"Failed": 2 (in Checks)'), [told.at(-1), pressed.at(-1)])
  await over(name); await sleep(400)
}
await theme("dark", "reduce")
// by voice: the agent's marks, on its own line and on the next one
const said = { ...SAMPLES.changegitlab.draw, marks: [{ open: "checks", at: "checks" }, { turn: "back", at: "asked" }] }
await line({ talk: "voice", state: "start", text: SAMPLES.changegitlab.text, startsAt: Date.now(), draw: said })
await sleep(SAMPLES.changegitlab.text.length * 20); await line({ talk: "voice", state: "end", ms: SAMPLES.changegitlab.text.length * 20 })
await sleep(500)
want("the agent opens a row and turns it over", (await card()).over, await card())
await line({ talk: "voice", line: 1, state: "start", text: "Here are the checks again.", startsAt: Date.now(), draw: { kind: "same", marks: [{ open: "checks", at: "checks" }] } })
await sleep(1500)
want("and opens a row on the card that is there", !(await card()).over && (await card()).path.at(-1) === "Checks", await card())
await over("voice"); await sleep(400)
for (const name of ["changearabic", "cardgithub", "testpassed", "worklab", "changemerged", "cardclosed"]) {
  await theme(name === "cardgithub" ? "light" : "dark", "reduce")
  await begin(name, SAMPLES[name].draw)
  const c = await card()
  want(`${name}: whole`, !c.hidden && c.inside && !c.scrolls && c.names, c)
  await shoot(`card-${name}-front`)
  await tap(".row button.main"); await shoot(`card-${name}-down`)
  await over(name); await sleep(400)
}
errors.push(...JSON.parse(await ev("JSON.stringify(ST.errs.splice(0))")))
}

if (!only || only === "video") {
// the player for a prepared recording (#4007): by voice, by hand and by keys. The recording is made here: three public pictures of Lumen with a soft tone, 30 s
const want = (what, ok, got) => { report[`video: ${what}`] = ok ? "ok" : got; if (!ok) errors.push(`video, ${what}: ${JSON.stringify(got)}`) }
const VIDEO = "lumen-tour-a1b2c3", dir = `${tmp}/videos/${VIDEO}`, file = `${tmp}/lumen-tour.mp4`, shots = ["lumen-mind-map", "lumen-graphs", "lumen-solids"].map((f) => path.join(import.meta.dirname, `../../../docs/public/screenshots/desktop-app/${f}.png`))
const fit = shots.map((_, i) => `[${i}:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1,fps=10[p${i}]`).join(";")
await new Promise((ok, no) => execFile("ffmpeg", ["-v", "error", "-y", ...shots.flatMap((f) => ["-loop", "1", "-t", "10", "-i", f]), "-f", "lavfi", "-t", "30", "-i", "sine=220", "-filter_complex", `${fit};[p0][p1][p2]concat=n=3:v=1[v]`, "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-preset", "ultrafast", "-g", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", file], (e, o, err) => (e ? no(new Error(err)) : ok())))
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(`${dir}/video.json`, JSON.stringify({ id: VIDEO, title: "Lumen tour", file, size: fs.statSync(file).size, seconds: 30, width: 1280, height: 720, lang: "en", stills: [], made: "2027-01-02", sentences: [{ from: 0, to: 9.5, text: "A mind map opens one branch at a time." }, { from: 10.2, to: 14, text: "A graph moves when you pull its slider." }, { from: 14.5, to: 19.5, text: "Here both lines meet at the same point." }, { from: 20.5, to: 29, text: "And a solid turns under your hand." }] }))
const SAY = "We spoke about the graph here. Listen to this part.", draw = { kind: "video", id: VIDEO, items: [{ from: 12, t: "The graph", at: "graph" }], marks: [{ play: true, at: "listen" }] }
const box = async (sel) => JSON.parse(await ev(`JSON.stringify((() => { const r = document.querySelector('#player ${sel}').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })())`))
const now = async () => JSON.parse(await ev(`JSON.stringify((() => { const E = document.getElementById('player'), v = E.querySelector('video'), q = (s) => E.querySelector(s), r = E.getBoundingClientRect(); return { hidden: E.hidden, paused: v.paused, at: +v.currentTime.toFixed(1), rate: v.playbackRate, name: q('.name').textContent, cap: q('.cap').textContent, time: q('.time').textContent, none: q('.none').textContent, ring: !q('.ring').hasAttribute('hidden'), ask: q('.ask').ariaLabel, inside: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, voice: a.paused } })())`))
const tap = async (sel) => { const [x, y, w, h] = await box(sel), p = [x + w / 2, y + h / 2]; await mouse("mousePressed", p); await mouse("mouseReleased", p); await sleep(450) }
const circle = async (x0, y0, x1, y1) => { const [x, y, w, h] = await box(".pic"), p = (a, b) => [x + w * a, y + h * b]; await mouse("mousePressed", p(x0, y0)); for (const q of [p(x1, y0), p(x1, y1), p(x0, y1), p(x0, y0 + 0.02)]) await mouse("mouseMoved", q); await mouse("mouseReleased", p(x0, y0 + 0.02)); await sleep(450) }
const until = async (test, ms = 6000) => { let c; for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { c = await now(); if (test(c)) return c } return c }
const asked = () => told.filter((t) => t.why).length

await line({ talk: "tour", state: "start", text: SAY, startsAt: Date.now(), draw })
await line({ talk: "tour", state: "end", ms: 3000 })
let c = await until((q) => /graph$/.test(q.name))
want("it goes to the moment at its word, and waits", !c.hidden && c.inside && c.paused && c.at === 12 && c.cap.startsWith("A graph moves") && c.name === "Lumen tour · The graph" && c.time === "0:12 / 0:30", c)
await sleep(500); await shoot("video-waits")
c = await now(); want("it is silent while the agent speaks", c.paused, c)
c = await until((q) => !q.paused && q.at > 12.5)
want("it plays when the voice is done", !c.paused && c.at > 12.5, c)
// words that come just after it began are still the same breath: it goes on after them. Later ones stop it for good
await sleep(2200)
await line({ talk: "tour", line: 1, state: "start", text: "One more word about it.", startsAt: Date.now() })
await line({ talk: "tour", line: 1, state: "end", ms: 1200 })
await sleep(2600)
c = await now(); want("the agent's next words stop it, and it stays on the screen", c.paused && !c.hidden, c)
c = await until(() => /is at 0:1/.test(told.at(-1)?.text)); want("the agent hears where it stopped, with the words said there", /"Lumen tour" \(video lumen-tour-a1b2c3\) is at 0:1\d of 0:30\. Said in it just before.*A graph moves/.test(told.at(-1)?.text), told.at(-1))
await tap(".go"); c = await until((q) => !q.paused); want("the button plays it", !c.paused, c); await shoot("video-plays")
await tap(".pic"); c = await now(); want("a press on the picture stops it", c.paused, c)
await key("ArrowRight", 39); await sleep(200); const on5 = await now(); want("the right arrow goes five seconds on", Math.abs(on5.at - c.at - 5) < 0.3, [c.at, on5.at])
await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 }); await sleep(300); c = await now(); want("Space plays it", !c.paused, c)
await circle(0.55, 0.3, 0.85, 0.7); c = await now()
want("a circle stops it and marks the part", c.paused && c.ring && c.ask === "Explain this part", c)
await sleep(300); await shoot("video-circle")
let before = asked(); await tap(".ask"); await sleep(300)
want("the bubble asks about that part", asked() > before && /They circled a place of the picture: from 5\d% to 8\d% from the left/.test(told.at(-1).text), [told.at(-1)])
await key("Escape", 27); await sleep(100); c = await now(); want("Esc lets go of the circle", !c.ring && !c.hidden, c)
await tap(".fast"); c = await now(); want("the speed button makes it faster", c.rate === 1.25, c)
// the next answer of the talk, after a pause: the player stays, and the agent's marks reach it
await ev("live.t0 -= 20; 0")
await line({ talk: "tour", line: 2, state: "start", text: "Look at this corner. Now later on.", startsAt: Date.now(), draw: { kind: "same", marks: [{ to: 15, at: "look" }, { circle: "picture", box: [10, 10, 30, 30], at: "corner" }] } })
await line({ talk: "tour", line: 2, state: "end", ms: 2000 }); await sleep(2400); c = await now()
want("the agent jumps and circles on the player that is there", !c.hidden && c.at === 15 && c.ring && c.cap.startsWith("Here both lines"), c)
await line({ talk: "tour", state: "cut" })
await line({ talk: "other", state: "start", text: "Something else now, with nothing to show for it.", startsAt: Date.now(), draw: SAMPLES.number.draw }); await sleep(1200)
c = await now(); want("another drawing puts it away, silent, and the agent hears that", c.hidden && c.paused && told.at(-1).text === "", [c, told.at(-1)])
await line({ talk: "other", state: "cut" }); await sleep(300)

// a kept answer: it plays after the last word, and stays at the end
const wav = Buffer.alloc(44 + 8000 * 3, 128)
wav.write("RIFF", 0); wav.writeUInt32LE(36 + 24000, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(24000, 40)
for (const d of ["runs", "audio"]) fs.mkdirSync(`${tmp}/data/${d}`, { recursive: true })
const KEPT = "rplvideo001"
fs.writeFileSync(`${tmp}/data/audio/${KEPT}.m4a`, wav)
fs.writeFileSync(`${tmp}/data/runs/${KEPT}.json`, JSON.stringify({ id: KEPT, agent: "a", question: "q", places: [{ move: "plain", set: await ev("run.places[0].set"), lines: [["Listen", "to", "this"].map((t, i) => ({ t, at: 0.2 + i * 0.5, to: 0.6 + i * 0.5 }))], draw: { kind: "video", id: VIDEO, items: [{ at: 0.2, from: 21 }], marks: [{ n: 0, how: "play", ids: [], at: 0.8 }] } }] }))
await ev(`load("${KEPT}", true).then(() => 0)`); await sleep(1800)
c = await now(); want("a kept answer: silent during its words", c.paused && c.at === 21 && !c.voice, c)
c = await until((q) => !q.paused && q.at > 21.3); want("a kept answer: it plays after the last word", !c.paused, c)
await sleep(1600); c = await now(); want("a kept answer: it stays at the end", !c.hidden && !c.paused && (await ev("$('ask').hidden")), c)
await ev("start().then(() => 0)"); await sleep(400); c = await now(); want("playing the answer again stops the recording", c.paused && !c.voice, c)
await ev("a.pause(); empty(); 0"); await sleep(200)

// the file is gone: its words are still there
fs.rmSync(file)
await line({ talk: "gone", state: "start", text: SAY, startsAt: Date.now(), draw }); await line({ talk: "gone", state: "end", ms: 2000 }); await sleep(1800)
c = await now(); want("a recording that was moved says so and keeps its words", !c.hidden && /no longer at its place/.test(c.none) && c.cap.startsWith("A graph moves"), c)
await shoot("video-lost")
before = asked(); await tap(".ask"); want("and can still be asked about", asked() > before, told.at(-1))
await line({ talk: "gone", state: "cut" }); await sleep(300)
errors.push(...JSON.parse(await ev("JSON.stringify(ST.errs.splice(0))")))
}

button.destroy()
console.log(JSON.stringify({ report, errors }, null, 1))
stop(errors.length ? 1 : 0)
