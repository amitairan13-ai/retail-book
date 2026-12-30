// App language: English, Hindi, Marathi, Gujarati, Tamil, Telugu. Remembered on this device.
//
// How it works: the screens stay written in English. When another language is chosen, the words on
// screen are swapped just after they are drawn, using /i18n/<language>.json (English → translation).
//   • English chosen: nothing here runs at all.
//   • No translation for a line, or the file can't load: that line stays in English. Never blank.
//   • Only what is SHOWN changes. What people type and what is saved never does. A WhatsApp message a
//     person sends themselves goes in their app's language (message() below), whole or not at all.
//   • Bills, receipts and anything inside translate="no" always stay as they are.
// New words on a screen need no code: add the English line to the JSON files.
// In a key, {0} stands for a name or a few words, {0#} for a number, amount or date, and {0@} for a
// code with a digit in it, like room 101 or bed 101-2.
const I18N = (() => {
  const LANGS = [
    ['en', 'English'],
    ['hi', 'हिन्दी'],
    ['mr', 'मराठी'],
    ['gu', 'ગુજરાતી'],
    ['ta', 'தமிழ்'],
    ['te', 'తెలుగు'],
  ];
  const STORE = 'app_lang';
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  const SKIP =
    'script,style,code,noscript,iframe,[translate="no"],[contenteditable="true"],.notranslate';
  const SLOT = /\{\d[#@]?\}/;
  const NUM = '[₹+\\-−]{0,2}\\s?\\d[\\d,.:/%₹\\s\\-−–]*';

  let lang = 'en';
  let dict = null; // Map: English → translation
  let patterns = []; // keys with {0}, most specific first
  let months = null;
  let observer = null;
  let cache = new Map();
  let strict = false; // a WhatsApp message: all of a line or nothing, and names left alone
  let nodeSrc = new WeakMap(); // text node → its English text
  let nodeOut = new WeakMap(); // text node → what we wrote there
  let attrSrc = new WeakMap(); // element → { attribute: { src, out } }
  const reverse = new Map(); // translation → English, for code that reads a label and writes it back
  const listeners = new Set();
  const loaded = {};

  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  const safe = (v) => (LANGS.some(([c]) => c === v) ? v : 'en');
  function saved() {
    try {
      return safe(localStorage.getItem(STORE));
    } catch {
      return 'en'; // private mode
    }
  }

  // ── Looking a line up ──────────────────────────────────────────────────
  function build(data) {
    dict = new Map();
    patterns = [];
    months = null;
    const D =
      '\\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]*,? ?(?:\\d{4})?(?:,? \\d{1,2}:\\d{2}(?: ?[ap]m)?)?';
    for (const [en, out] of Object.entries(data)) {
      if (en === '@months') {
        months = out;
        continue;
      }
      if (typeof out !== 'string' || !out) continue;
      if (!SLOT.test(en)) {
        dict.set(en, out);
        continue;
      }
      const order = [];
      const body = en
        .split(/(\{\d[#@]?\})/)
        .map((part) => {
          const m = part.match(/^\{(\d)([#@]?)\}$/);
          if (!m) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          order.push(m[1]);
          if (m[2] === '#') return `((?:${D})|(?:${NUM}))`;
          return m[2] ? '([^\\s,:·]*\\d[^\\s,:·]*)' : '([^·]{1,60}?)';
        })
        .join('');
      patterns.push({
        // A name at the end never swallows the full stop after it.
        re: new RegExp(`^${body}${/\{\d@?\}$/.test(en) ? '(?<![.!?:…])' : ''}$`),
        order,
        out,
        // Cheap test first: the longest fixed piece must be there at all.
        must: en
          .split(SLOT)
          .sort((a, b) => b.length - a.length)[0]
          .trim(),
        weight: en.split(SLOT).join('').length,
      });
    }
    patterns.sort((a, b) => b.weight - a.weight);
  }

  /** "05 Dec 2026" → month in this language. Digits stay as they are, so amounts are never misread. */
  function dates(s) {
    if (!months) return s;
    // Real month names only: "Maroon" is a colour, not March.
    const my = s.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?(| \d{2}| \d{4})$/);
    if (my && months[my[1]]) return months[my[1]] + my[2];
    // Only when the date is all there is: never a translated month inside an English sentence.
    if (/[A-Za-z]{3}/.test(s.replace(/\d{1,2} [A-Z][a-z]{2,8}/g, ''))) return s;
    return s.replace(
      /(\d{1,2} )(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)(?=$|[ ,])/g,
      (all, d, m) => d + (months[m.slice(0, 3)] || m),
    );
  }

  function core(s) {
    const hit = dict.get(s);
    if (hit !== undefined) return hit;
    for (const p of patterns) {
      if (p.must && !s.includes(p.must)) continue;
      const m = s.match(p.re);
      if (!m) continue;
      const got = {};
      p.order.forEach((n, i) => {
        // In a message, a PG called "Home" or a guest called "Rent" keeps their name.
        const word = !strict || /^[a-z]|^(Cash|Bank|Card|Cheque)\b|^\d|^[A-Z][a-z]+ \d{4}$/.test(m[i + 1]);
        got[n] = (word ? line(m[i + 1]) : null) ?? m[i + 1];
      });
      return p.out.replace(/\{(\d)\}/g, (all, n) => (n in got ? got[n] : all));
    }
    return null;
  }

  function line(s) {
    const whole = core(s);
    if (whole !== null) return whole;
    // "✅ Check In", "Name *", "Rent:" → the words alone, keeping the signs around them.
    const m = s.match(/^([^\p{L}\p{N}₹{]*)(.*?)([\s:*…→›.!?]*)$/su);
    if (m && m[2] && (m[1] || m[3])) {
      // A piece after a link can start with a comma: ", then tell your PG."
      const inner = core(m[2]) ?? core(m[1] + m[2])?.slice(m[1].length) ?? null;
      if (inner !== null) return m[1] + inner + (lang === 'hi' && m[3] === '.' && m[2].split(' ').length > 3 ? '।' : m[3]);
    }
    // "Paid · 3 days left" → each part by itself.
    for (const sep of [' · ', ' — '])
      if (s.includes(sep)) {
        let any = false;
        let left = false;
        const parts = s.split(sep).map((x) => {
          const t = x.trim() ? line(x.trim()) : null;
          if (t === null) {
            left = true;
            return x;
          }
          any = true;
          return t;
        });
        if (any && !(strict && left)) return parts.join(sep);
      }
    // "Sentence one. Sentence two?" → only when EVERY sentence is known: never half and half.
    const said = s.split(/(?<=[.!?][)"”’]?) (?=[^\s])/);
    if (said.length > 1 && said.length < 12) {
      const out = said.map((x) => (/\p{L}/u.test(x) ? line(x) : x));
      if (out.every((x) => x !== null)) return out.join(' ');
    }
    const d = dates(s);
    return d === s ? null : d;
  }

  /** The translation of a whole line, or the same text back when there is none. */
  function translate(text) {
    if (!dict || !text || !/[A-Za-z]/.test(text)) return text;
    if (cache.has(text)) return cache.get(text);
    const s = squash(text);
    const t = s.length > 600 ? null : line(s);
    let out = text;
    if (t !== null && t !== s) {
      out = text.match(/^\s*/)[0] + t + text.match(/\s*$/)[0];
      if (reverse.size > 5000) reverse.clear();
      reverse.set(squash(out), s);
    }
    if (cache.size > 5000) cache = new Map();
    cache.set(text, out);
    return out;
  }

  /**
   * A WhatsApp message in the app's language, line by line. If even one line has no translation, the
   * WHOLE message stays in English: a guest never gets half and half. Links are untouched, and so is
   * anything in `keep` (item lines, an offer the owner typed).
   */
  function message(text, keep = []) {
    if (!dict || lang === 'en' || !text) return text;
    strict = true;
    try {
      const whole = new Set(keep);
      const typed = keep.filter((k) => k && k.length >= 10).sort((a, b) => b.length - a.length);
      const out = String(text)
        .split('\n')
        .map((l) => {
          if (!l.trim() || whole.has(l) || l.startsWith('— ')) return l; // blank, kept, or the signature
          const held = [];
          const hold = (x) => `⟦${held.push(x) - 1}⟧`;
          let s = l;
          for (const k of typed) s = s.split(k).join(hold(k));
          s = s.replace(/https?:\/\/\S+/g, hold);
          if (!/\p{L}/u.test(s)) return l;
          const t = line(squash(s));
          if (t === null || held.some((_, i) => s.includes(`⟦${i}⟧`) !== t.includes(`⟦${i}⟧`))) throw 0;
          return l.match(/^\s*/)[0] + t.replace(/⟦(\d+)⟧/g, (all, i) => held[i]);
        })
        .join('\n');
      // A very long link may not open in WhatsApp; the English one is several times shorter.
      return encodeURIComponent(out).length > 7000 ? text : out;
    } catch {
      return text;
    } finally {
      strict = false;
    }
  }

  // ── Writing it on the screen ───────────────────────────────────────────
  const skipped = (el) => !el || !!el.closest(SKIP);
  /** Text the app put there. If the app copied our translation back, find its English again. */
  const english = (t) => reverse.get(squash(t)) ?? t;

  function textRun(node) {
    // Neighbouring pieces ("Bill ", "12", " saved") are one sentence: translate them together.
    let first = node;
    while (first.previousSibling && first.previousSibling.nodeType === 3) first = first.previousSibling;
    const run = [];
    for (let n = first; n && n.nodeType === 3; n = n.nextSibling) run.push(n);
    return run;
  }

  function paintRun(run) {
    for (const n of run) if (!nodeSrc.has(n) || nodeOut.get(n) !== n.data) nodeSrc.set(n, english(n.data));
    const src = run.map((n) => nodeSrc.get(n));
    const joined = src.join('');
    const t = lang === 'en' ? joined : translate(joined);
    const want = t !== joined ? run.map((_, i) => (i ? '' : t)) : src.map((s) => (lang === 'en' ? s : translate(s)));
    run.forEach((n, i) => {
      if (n.data !== want[i]) n.data = want[i];
      nodeOut.set(n, want[i]);
    });
  }

  function paintAttrs(el) {
    if (!el.hasAttribute) return;
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const now = el.getAttribute(a);
      const all = attrSrc.get(el) || {};
      if (!all[a] || all[a].out !== now) all[a] = { src: english(now) };
      const want = lang === 'en' ? all[a].src : translate(all[a].src);
      all[a].out = want;
      attrSrc.set(el, all);
      if (want !== now) el.setAttribute(a, want);
    }
  }

  function paintTree(root) {
    if (root.nodeType === 3) {
      if (root.parentElement && !skipped(root.parentElement)) paintParent(root);
      return;
    }
    if (root.nodeType !== 1 || skipped(root)) return;
    const walk = document.createTreeWalker(root, 5, {
      acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? 2 : 1),
    });
    const texts = [];
    for (let n = root; n; n = walk.nextNode()) {
      if (n.nodeType === 1) paintAttrs(n);
      else if (!n.previousSibling || n.previousSibling.nodeType !== 3) texts.push(n);
    }
    texts.forEach(paintParent);
  }

  function paintParent(node) {
    const el = node.parentElement;
    if (!el || el.tagName === 'TEXTAREA') return; // what a person typed
    // An <option> without a value SAVES its visible words: pin the English value first.
    if (el.tagName === 'OPTION' && !el.hasAttribute('value'))
      el.setAttribute('value', squash(textRun(node).map((n) => (nodeOut.get(n) === n.data ? nodeSrc.get(n) : n.data)).join('')));
    paintRun(textRun(node));
  }

  function onChange(records) {
    try {
      const again = new Set();
      for (const r of records) {
        if (r.type === 'characterData') {
          // Our own writes are never reported here, so this is the app's new text.
          nodeSrc.set(r.target, english(r.target.data));
          nodeOut.set(r.target, r.target.data);
          again.add(r.target);
        } else if (r.type === 'attributes') {
          const all = attrSrc.get(r.target);
          if (all) delete all[r.attributeName];
          if (!skipped(r.target)) paintAttrs(r.target);
        } else {
          r.addedNodes.forEach((n) => again.add(n));
          // A piece was taken out of a sentence: the pieces left are translated again.
          for (const n of [r.previousSibling, r.nextSibling]) if (n && n.nodeType === 3) again.add(n);
        }
      }
      for (const n of again) if (n.isConnected) paintTree(n);
      observer?.takeRecords(); // forget our own writes
    } catch (e) {
      stop(); // a fault here must never break the app: go back to plain English
      console.warn('[language] switched off:', e?.message);
    }
  }

  function start() {
    if (!observer) observer = new MutationObserver(onChange);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });
  }

  function flush() {
    const left = observer ? observer.takeRecords() : [];
    if (left.length) onChange(left);
  }

  function stop() {
    observer?.disconnect();
    observer = null;
    lang = 'en';
    try {
      paintTree(document.body);
    } catch {
      /* leave the screen as it is */
    }
    document.documentElement.lang = 'en';
    listeners.forEach((fn) => fn(lang));
  }

  async function load(code) {
    if (!loaded[code]) {
      const r = await fetch(`/i18n/${code}.json`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      loaded[code] = await r.json();
    }
    return loaded[code];
  }

  let turn = 0;
  /** Switch language. Resolves true when done, false when the words couldn't be loaded. */
  async function set(code, { remember = true } = {}) {
    const to = safe(code);
    const mine = ++turn;
    if (to === 'en') {
      if (remember) store(to);
      if (lang !== 'en') {
        flush();
        stop();
      }
      return true;
    }
    let data;
    try {
      data = await load(to);
    } catch {
      return false; // no internet: keep the language now on screen
    }
    if (mine !== turn) return true; // another choice was made meanwhile
    if (remember) store(to);
    flush();
    observer?.disconnect();
    lang = to;
    cache = new Map();
    build(data);
    document.documentElement.lang = to;
    try {
      paintTree(document.body);
      start();
    } catch (e) {
      console.warn('[language] switched off:', e?.message);
      stop();
      return false;
    }
    listeners.forEach((fn) => fn(lang));
    return true;
  }

  function store(code) {
    try {
      localStorage.setItem(STORE, code);
    } catch {
      /* not remembered, still applied for this visit */
    }
  }

  /** Call once when the app starts. */
  function init() {
    const ask = window.confirm.bind(window);
    const tell = window.alert.bind(window);
    const lines = (m) => String(m ?? '').split('\n').map(translate).join('\n');
    window.confirm = (m) => ask(lang === 'en' ? m : lines(m));
    window.alert = (m) => tell(lang === 'en' ? m : lines(m));
    const want = saved();
    if (want === 'en') return;
    set(want, { remember: false }).then((ok) => {
      // Opened with no internet: try again when it is back.
      if (!ok) window.addEventListener('online', () => set(saved(), { remember: false }), { once: true });
    });
  }

  return {
    LANGS,
    init,
    set,
    saved,
    translate: (s) => (lang === 'en' ? s : translate(s)),
    message,
    current: () => lang,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();

export const { LANGS, init, set: setLanguage, saved, translate, message, current, onChange } = I18N;
