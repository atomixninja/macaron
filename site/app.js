// Macaron: unlocks the library with the passcode, shows each episode's words, plays Tom's clips.
// The lock must match tools/build.py and Dual Subs' macaron.js: PBKDF2-SHA256, 600 000 rounds, 512 bits,
// the first 256 as the AES-GCM key; a locked file is a 12-byte IV followed by the ciphertext.
'use strict';

const LOCK = { salt: 'macaron/v1/atomixninja', iterations: 600000 };
const KEY_STORE = 'macaron:key';      // the AES key made from the passcode (never the passcode itself)
const HEARD_STORE = 'macaron:heard';  // words whose clip has been played, for the progress line
const BEST_STORE = 'macaron:best';    // best quiz result per episode: { id: { score, total } }
const TYPES = [['verb', 'Verbes'], ['adj', 'Adjectifs'], ['noun', 'Noms'], ['other', 'Autres mots']];
const BOOK_COLOURS = ['#6e5b9a', '#5f7e9c', '#a8778c', '#6f8f62', '#8a6a4a', '#4f6d7a'];
const DOT = { verb: '#6e5b9a', adj: '#5f7e9c', noun: '#a8778c', other: '#6f8f62' };

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c != null && c !== false && c !== 0 && c !== ''));
  return node;
};
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  drop(key) { try { localStorage.removeItem(key); } catch {} },
};

// ---------- Lock ----------

const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function keyFromPasscode(passcode) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passcode.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(LOCK.salt), iterations: LOCK.iterations }, base, 512);
  return b64(bits.slice(0, 32));
}

let aesKey = null;
const useKey = async text => { aesKey = await crypto.subtle.importKey('raw', unb64(text), 'AES-GCM', false, ['decrypt']); };

async function openLocked(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw Object.assign(new Error(`${url}: ${res.status}`), { status: res.status });
  const blob = new Uint8Array(await res.arrayBuffer());
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12) }, aesKey, blob.slice(12));
}

async function loadLibrary() {
  try {
    return JSON.parse(new TextDecoder().decode(await openLocked('data/library.enc')));
  } catch (e) {
    if (e.status === 404) return { episodes: [] }; // nothing sent yet
    throw e;
  }
}

// ---------- Greeting ----------

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Bonne nuit.' : h < 18 ? 'Bonjour.' : 'Bonsoir.';
}

// ---------- Audio ----------
// One audio element, unlocked by the first touch, so clips can start after they've been decrypted (iOS).

const player = new Audio();
player.preload = 'auto';
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let unlocked = false;
addEventListener('pointerdown', () => {
  if (unlocked) return;
  unlocked = true;
  player.src = SILENCE;
  player.play().catch(() => {});
}, { once: false, capture: true });

const clipUrls = new Map(); // clip name -> promise of an object URL
function clipUrl(name) {
  if (!clipUrls.has(name)) {
    clipUrls.set(name, openLocked(`data/clips/${name}.enc`)
      .then(data => URL.createObjectURL(new Blob([data], { type: 'audio/mp4' })))
      .catch(e => { clipUrls.delete(name); throw e; }));
  }
  return clipUrls.get(name);
}

let playingButton = null;
async function play(name, button, onPlayed) {
  if (!name) return;
  playingButton?.classList.remove('playing');
  playingButton = button;
  button?.classList.add('playing');
  try {
    player.src = await clipUrl(name);
    await player.play();
    onPlayed?.();
  } catch {
    button?.classList.remove('playing');
  }
}
player.addEventListener('ended', () => playingButton?.classList.remove('playing'));
player.addEventListener('pause', () => playingButton?.classList.remove('playing'));

const speaker = size => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path d="M4 9v6h4l5 4V5L8 9z M16 8.5a5 5 0 0 1 0 7 M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
  return svg;
};

// ---------- Progress ----------

let library = { episodes: [] };
let heard = new Set(store.get(HEARD_STORE, []));
let best = store.get(BEST_STORE, {});
const heardKey = (ep, w) => `${ep.id}|${w.word}`;
const heardIn = ep => ep.words.filter(w => heard.has(heardKey(ep, w))).length;
function markHeard(ep, w) {
  if (heard.has(heardKey(ep, w))) return;
  heard.add(heardKey(ep, w));
  store.set(HEARD_STORE, [...heard]);
  document.querySelectorAll(`.w[data-word="${CSS.escape(w.word)}"]`).forEach(li => li.classList.add('heard'));
}
const starred = ep => best[ep.id] && best[ep.id].score / best[ep.id].total >= 0.8;

function showStats() {
  const words = library.episodes.reduce((n, e) => n + e.words.length, 0);
  const eps = library.episodes.length;
  const listened = library.episodes.reduce((n, e) => n + heardIn(e), 0);
  $('stats').replaceChildren(
    el('b', { textContent: `${words} ${words === 1 ? 'word' : 'words'}` }), ' from ',
    el('b', { textContent: `${eps} ${eps === 1 ? 'episode' : 'episodes'}` }), ` · ${listened} heard`);
}

const epNumber = ep => ep.season && ep.episode ? `S${ep.season}·É${ep.episode}` : ep.episode ? `É${ep.episode}` : '';

// ---------- Views ----------
// home (the shelf) · episode · quiz · results. The address (#ep=…) remembers the open episode.

const VIEWS = ['home', 'episode', 'quiz', 'results'];
function show(view) {
  for (const v of VIEWS) $(v).hidden = v !== view;
  document.body.dataset.view = view;
  $('picker').hidden = true;
  scrollTo(0, 0);
}
let current = null; // the open episode

// ---------- Home: the shelf ----------

function hashOf(text) { let h = 0; for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

function bookFor(ep, i) {
  const total = ep.words.length || 1;
  const book = el('button', { type: 'button', className: 'book' },
    el('span', { className: 'band top' }),
    el('span', { className: 'spine', textContent: ep.show }),
    el('span', { className: 'ep', textContent: epNumber(ep) }),
    el('span', { className: 'band bottom' }));
  book.setAttribute('aria-label', [ep.show, epNumber(ep), ep.title].filter(Boolean).join(', '));
  book.style.setProperty('--colour', BOOK_COLOURS[i % BOOK_COLOURS.length]);
  book.style.setProperty('--h', `${146 + hashOf(ep.id) % 24}px`);
  const part = heardIn(ep) / total;
  if (part > 0) {
    const ribbon = el('span', { className: 'ribbon' });
    ribbon.style.height = `${Math.max(8, Math.round(part * 96))}px`;
    book.append(ribbon);
  }
  if (starred(ep)) book.append(el('span', { className: 'star', textContent: '★' }));
  book.addEventListener('click', () => openEpisode(ep));
  return book;
}

function showShelf() {
  const eps = library.episodes;
  $('empty').hidden = eps.length > 0;
  $('shelves').hidden = !eps.length;
  const perShelf = 5;
  const items = [...eps.map(bookFor), el('div', { className: 'book ghost', ariaHidden: 'true' }, el('span', { className: 'spine', textContent: 'le prochain…' }))];
  const shelves = [];
  for (let i = 0; i < items.length; i += perShelf) {
    const shelf = el('div', { className: 'shelf' }, ...items.slice(i, i + perShelf), el('div', { className: 'plank' }));
    shelves.push(shelf);
  }
  shelves[0]?.insertBefore(plant(), shelves[0].querySelector('.plank'));
  $('shelves').replaceChildren(...shelves);
}

function plant() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'plant');
  svg.setAttribute('viewBox', '0 0 40 56');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path d="M10 38h20l-3 18H13z" fill="#9a5a44"/><g fill="#6f8f62"><ellipse cx="14" cy="24" rx="5" ry="13" transform="rotate(-25 14 24)"/><ellipse cx="21" cy="18" rx="5" ry="16"/><ellipse cx="28" cy="25" rx="5" ry="12" transform="rotate(28 28 25)"/></g>';
  return svg;
}

function showHome() {
  document.body.classList.remove('is-locked');
  $('lock').hidden = true;
  $('scene').setAttribute('preserveAspectRatio', 'xMidYMax slice');
  $('hello').textContent = greeting();
  showStats();
  showShelf();
  show('home');
  if (location.hash) history.replaceState(null, '', location.pathname);
}

// ---------- Episode ----------

function wordItem(ep, w) {
  const li = el('li', { className: 'w' });
  li.dataset.word = w.word;
  li.classList.toggle('heard', heard.has(heardKey(ep, w)));
  const heardIt = () => markHeard(ep, w);

  const row = el('button', { type: 'button', className: 'row' },
    el('span', { className: 'fr', lang: 'fr', textContent: w.word }),
    el('span', { className: 'en', textContent: w.translations?.en || '' }),
    el('span', { className: 'heard-dot' }),
    el('span', { className: 'n', textContent: w.count ? `×${w.count}` : '' }));
  row.setAttribute('aria-expanded', 'false');
  const big = el('button', { type: 'button', className: 'play', ariaLabel: `Écouter « ${w.word} »` }, speaker(22));
  big.addEventListener('click', () => play(w.clip, big, heardIt));

  li.append(el('div', { className: 'head' }, row, big), el('div', { className: 'fold' }, el('div', {}, wordDetails(w))));

  row.addEventListener('click', () => {
    const open = !li.classList.contains('open');
    document.querySelectorAll('.w.open').forEach(o => {
      o.classList.remove('open');
      o.querySelector('.row').setAttribute('aria-expanded', 'false');
    });
    if (!open) return;
    li.classList.add('open');
    row.setAttribute('aria-expanded', 'true');
    play(w.clip, big, heardIt);           // Tom says the word as it opens
    if (w.sentenceClip) clipUrl(w.sentenceClip).catch(() => {}); // and the sentence is ready to play
    setTimeout(() => {
      const r = li.getBoundingClientRect();
      if (r.bottom > innerHeight) li.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 380);
  });
  return li;
}

// The translation, the forms heard and the example sentence (also shown after a quiz answer).
function wordDetails(w, { compact = false } = {}) {
  const s = w.sentence;
  const forms = (w.heard ?? []).filter(f => f !== w.word);
  return el('div', { className: 'more' },
    w.translations?.en && el('p', { className: 'tr', textContent: w.translations.en }),
    !compact && w.translations?.ar && el('p', { className: 'tr', lang: 'ar', dir: 'rtl', textContent: w.translations.ar }),
    !compact && w.count && el('p', { className: 'forms' }, `Heard ${w.count} ${w.count === 1 ? 'time' : 'times'}`,
      ...(forms.length ? [' as ', ...forms.flatMap((f, i) => [i ? ', ' : '', el('em', { lang: 'fr', textContent: f })])] : [])),
    s ? (() => {
      const small = el('button', { type: 'button', className: 'play small', ariaLabel: 'Écouter la phrase' }, speaker(18));
      small.addEventListener('click', () => play(w.sentenceClip, small));
      return el('div', { className: 'ex' },
        el('div', {},
          el('p', { className: 'fr-s', lang: 'fr', textContent: s.fr }),
          s.en && el('p', { className: 'en-s', textContent: s.en }),
          !compact && el('p', { className: 'src' }, el('a', { href: `https://tatoeba.org/en/sentences/show/${encodeURIComponent(s.id)}`, target: '_blank', rel: 'noopener', textContent: 'Sentence from Tatoeba' }))),
        small);
    })() : (!compact && el('p', { className: 'no-ex', textContent: 'No simple example found for this word yet.' })));
}

function episodeProgress(ep) {
  const n = heardIn(ep), total = ep.words.length;
  $('ep-heard').replaceChildren(el('b', { textContent: n }), ` / ${total} heard`);
  const b = best[ep.id];
  $('ep-best').replaceChildren(...(b ? ['Best quiz ', el('b', { textContent: b.score }), ` / ${b.total}`] : ['No quiz yet']));
  $('ep-bar').style.width = `${total ? Math.round(n / total * 100) : 0}%`;
}

function openEpisode(ep, { push = true } = {}) {
  current = ep;
  $('ep-kicker').textContent = [ep.show, ep.season && `Saison ${ep.season}`, ep.episode && `Épisode ${ep.episode}`].filter(Boolean).join(' · ');
  $('ep-title').textContent = ep.title || ep.show;
  episodeProgress(ep);
  $('words').replaceChildren(...TYPES.flatMap(([type, label]) => {
    const list = ep.words.filter(w => (w.type || 'other') === type).sort((a, b) => (b.count || 0) - (a.count || 0));
    if (!list.length) return [];
    const h3 = el('h3', {}, el('i'), `${label} · ${list.length}`);
    h3.style.setProperty('--dot', DOT[type]);
    return [h3, el('ol', { className: 'words' }, ...list.map(w => wordItem(ep, w)))];
  }));
  show('episode');
  if (push) history.pushState({ ep: ep.id }, '', `#ep=${encodeURIComponent(ep.id)}`);
}

$('ep-back').addEventListener('click', () => history.state?.ep ? history.back() : showHome());
addEventListener('popstate', () => {
  if (!aesKey) return;
  const id = new URLSearchParams(location.hash.slice(1)).get('ep');
  const ep = library.episodes.find(e => e.id === id);
  if (ep) openEpisode(ep, { push: false }); else showHome();
});

// ---------- Quiz ----------
// Four kinds of question, mixed: meaning (French → English), reverse (English → French),
// listening (Tom → French) and sentence (fill the gap). Distractors come from the same episode.

const shuffle = list => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const KIND_LABEL = { meaning: 'Meaning · what does it mean?', reverse: 'Reverse · how do you say it?', listening: 'Listening · which word?', sentence: 'Sentence · which word is missing?' };

// The example sentence with the word (or the form of it that appears) replaced by a gap.
function gapped(w) {
  const s = w.sentence?.fr;
  if (!s) return null;
  const forms = [...new Set([w.word, ...(w.heard ?? [])])].sort((a, b) => b.length - a.length);
  for (const f of forms) {
    const re = new RegExp(`(^|[^\\p{L}])(${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\p{L}])`, 'iu');
    const m = s.match(re);
    if (m) {
      const at = m.index + m[1].length;
      return { before: s.slice(0, at), after: s.slice(at + m[2].length), answer: m[2] };
    }
  }
  return null;
}

function kindsFor(w) {
  const kinds = [];
  if (w.translations?.en) kinds.push('meaning', 'reverse');
  if (w.clip) kinds.push('listening');
  if (gapped(w)) kinds.push('sentence');
  return kinds.length ? kinds : ['listening'];
}

function makeQuestions(ep, words) {
  const pool = ep.words.length >= 4 ? ep.words : library.episodes.flatMap(e => e.words);
  let cycle = [];
  return shuffle(words).map(w => {
    const possible = kindsFor(w);
    // Take kinds from a shuffled cycle so all four turn up evenly, skipping ones this word can't do.
    if (!cycle.length) cycle = shuffle(['meaning', 'reverse', 'listening', 'sentence']);
    let i = cycle.findIndex(k => possible.includes(k));
    const kind = i >= 0 ? cycle.splice(i, 1)[0] : possible[Math.floor(Math.random() * possible.length)];
    const byFrench = kind !== 'meaning';
    const label = x => byFrench ? x.word : x.translations?.en;
    // Distractors: same type of word first (verbs with verbs), all different from the answer.
    const others = shuffle(pool.filter(o => o !== w && label(o) && label(o) !== label(w)));
    others.sort((a, b) => ((b.type === w.type) - (a.type === w.type)));
    const picks = [];
    for (const o of others) { if (!picks.some(p => label(p) === label(o))) picks.push(o); if (picks.length === 3) break; }
    return { w, kind, options: shuffle([w, ...picks]).map(o => ({ text: label(o), right: o === w })) };
  });
}

let quiz = null; // { ep, questions, i, score, missed }

function startQuiz(ep, words) {
  quiz = { ep, questions: makeQuestions(ep, words), i: 0, score: 0, missed: [] };
  show('quiz');
  showQuestion();
}

function showQuestion() {
  const { questions, i, score } = quiz;
  const q = questions[i];
  $('q-count').textContent = `${i + 1} / ${questions.length}`;
  $('q-score').textContent = `✓ ${score}`;
  $('q-bar').style.width = `${i / questions.length * 100}%`;
  $('q-kind').textContent = KIND_LABEL[q.kind];
  $('q-reveal').hidden = true;
  $('q-next').hidden = true;

  const playBtn = (size = 26) => {
    const b = el('button', { type: 'button', className: 'play big', ariaLabel: 'Écouter' }, speaker(size));
    b.addEventListener('click', () => play(q.w.clip, b, () => markHeard(quiz.ep, q.w)));
    return b;
  };
  let card;
  if (q.kind === 'meaning') {
    card = [el('p', { className: 'q-big', lang: 'fr', textContent: q.w.word }), playBtn()];
  } else if (q.kind === 'reverse') {
    card = [el('p', { className: 'q-hint', textContent: 'In French?' }), el('p', { className: 'q-big en', textContent: q.w.translations.en })];
  } else if (q.kind === 'listening') {
    const b = playBtn(34);
    b.classList.add('huge');
    card = [el('p', { className: 'q-hint', textContent: 'Listen to Tom…' }), b, el('p', { className: 'q-hint', textContent: 'tap to hear the word, as often as you like' })];
  } else {
    const g = gapped(q.w);
    card = [el('p', { className: 'q-sentence', lang: 'fr' }, g.before, el('span', { className: 'gap', textContent: '?' }), g.after),
      q.w.sentence.en && el('p', { className: 'q-hint', textContent: q.w.sentence.en }),
      g.answer.toLowerCase() !== q.w.word && el('p', { className: 'q-hint small', textContent: 'The word appears here in another form.' })];
  }
  $('q-card').replaceChildren(...card.filter(Boolean));

  $('q-answers').replaceChildren(...q.options.map(o => {
    const b = el('button', { type: 'button', className: 'ans', textContent: o.text });
    if (q.kind !== 'meaning') b.lang = 'fr';
    b.addEventListener('click', () => answer(q, o, b));
    return b;
  }));
}

function answer(q, chosen, button) {
  const buttons = [...$('q-answers').children];
  if (buttons.some(b => b.disabled)) return;
  buttons.forEach((b, k) => {
    b.disabled = true;
    if (q.options[k].right) { b.classList.add('ok'); b.textContent = `✓ ${b.textContent}`; }
  });
  if (chosen.right) quiz.score++;
  else { button.classList.add('no'); quiz.missed.push(q.w); }
  $('q-score').textContent = `✓ ${quiz.score}`;
  // Show the word in full, with a button to hear it (sound only ever plays on a tap in the quiz).
  const hear = el('button', { type: 'button', className: 'play small', ariaLabel: `Écouter « ${q.w.word} »` }, speaker(16));
  hear.addEventListener('click', () => play(q.w.clip, hear, () => markHeard(quiz.ep, q.w)));
  $('q-reveal').replaceChildren(el('div', { className: 'r-head' }, el('p', { className: 'r-word' }, el('b', { lang: 'fr', textContent: q.w.word }), q.w.translations?.en ? ` · ${q.w.translations.en}` : ''), hear), wordDetails(q.w, { compact: true }));
  $('q-reveal').querySelector('.tr')?.remove();
  $('q-reveal').hidden = false;
  $('q-next').textContent = quiz.i + 1 < quiz.questions.length ? 'Suivant →' : 'Voir le score →';
  $('q-next').hidden = false;
  $('q-next').focus({ preventScroll: true });
  $('q-next').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

$('q-next').addEventListener('click', () => {
  quiz.i++;
  if (quiz.i < quiz.questions.length) { showQuestion(); scrollTo(0, 0); } else showResults();
});
$('quiz-close').addEventListener('click', () => openEpisode(quiz.ep, { push: false }));

function showResults() {
  const { ep, score, missed, questions } = quiz;
  const total = questions.length;
  const pct = score / total;
  $('r-score').textContent = score;
  $('r-total').textContent = ` / ${total}`;
  $('r-msg').textContent = pct === 1 ? 'Parfait !' : pct >= 0.9 ? 'Excellent !' : pct >= 0.7 ? 'Très bien !' : pct >= 0.5 ? 'Pas mal !' : 'On continue !';
  // A quiz of the missed words only doesn't count as a best score.
  const counts = !quiz.redo;
  const old = best[ep.id];
  const isBest = counts && (!old || pct > old.score / old.total || (pct === old.score / old.total && total > old.total));
  if (isBest) { best[ep.id] = { score, total }; store.set(BEST_STORE, best); }
  $('r-best').textContent = isBest && old ? 'New best for this episode ★' : isBest ? 'Your first score for this episode' : old ? `Best so far: ${old.score} / ${old.total}` : '';

  $('r-missed').hidden = !missed.length;
  $('r-missed').replaceChildren(el('h3', { textContent: `To review · ${missed.length}` }), ...missed.map(w => {
    const b = el('button', { type: 'button', className: 'play small', ariaLabel: `Écouter « ${w.word} »` }, speaker(16));
    b.addEventListener('click', () => play(w.clip, b, () => markHeard(ep, w)));
    return el('div', { className: 'mw' }, el('b', { lang: 'fr', textContent: w.word }), el('span', { textContent: w.translations?.en || '' }), b);
  }));
  $('r-redo').hidden = !missed.length;
  $('r-redo').textContent = `Redo the ${missed.length} I missed`;
  show('results');
}

$('r-redo').addEventListener('click', () => {
  const { ep, missed } = quiz;
  startQuiz(ep, missed);
  quiz.redo = true;
});
$('r-new').addEventListener('click', () => openPicker(quiz.ep));
$('r-back').addEventListener('click', () => openEpisode(quiz.ep, { push: false }));

// How many words? 10, 25 or all of them.
let pickN = 25;
function openPicker(ep) {
  const total = ep.words.length;
  const sizes = [...new Set([10, 25, total].filter(n => n <= total))];
  if (!sizes.includes(pickN)) pickN = sizes[Math.min(1, sizes.length - 1)];
  $('picker-opts').replaceChildren(...sizes.map(n => {
    const b = el('button', { type: 'button', className: 'opt' }, el('b', { className: 'serif', textContent: n }),
      el('span', { textContent: n === total ? 'all' : n === 10 ? 'quick' : 'half' }));
    b.setAttribute('aria-pressed', String(n === pickN));
    b.addEventListener('click', () => {
      pickN = n;
      $('picker-opts').querySelectorAll('.opt').forEach(o => o.setAttribute('aria-pressed', String(o === b)));
    });
    return b;
  }));
  $('picker').hidden = false;
  $('picker-go').onclick = () => startQuiz(ep, shuffle(ep.words).slice(0, pickN));
}
$('quiz-open').addEventListener('click', () => openPicker(current));
$('picker-dim').addEventListener('click', () => { $('picker').hidden = true; });

// ---------- Offline ----------

// Fetch every clip once in the background, so the words work offline (the service worker keeps them).
async function warmClips() {
  const names = library.episodes.flatMap(e => e.words.flatMap(w => [w.clip, w.sentenceClip])).filter(Boolean);
  for (const name of names) {
    await fetch(`data/clips/${name}.enc`).catch(() => {});
  }
}

function opened() {
  const id = new URLSearchParams(location.hash.slice(1)).get('ep');
  const ep = library.episodes.find(e => e.id === id);
  showHome();
  if (ep) openEpisode(ep);
  if ('requestIdleCallback' in window) requestIdleCallback(warmClips); else setTimeout(warmClips, 2000);
}

function showLock(message = '') {
  document.body.classList.add('is-locked');
  for (const v of VIEWS) $(v).hidden = true;
  $('picker').hidden = true;
  $('lock').hidden = false;
  $('scene').setAttribute('preserveAspectRatio', 'xMaxYMax slice');
  $('lock-hello').textContent = greeting();
  $('lock-msg').textContent = message;
}

$('lock-form').addEventListener('submit', async e => {
  e.preventDefault();
  const passcode = $('passcode').value;
  if (!passcode) return;
  $('enter').disabled = true;
  $('lock-msg').textContent = 'Un instant…';
  try {
    const key = await keyFromPasscode(passcode);
    await useKey(key);
    library = await loadLibrary();
    store.set(KEY_STORE, key);
    $('passcode').value = '';
    opened();
  } catch (err) {
    aesKey = null;
    const wrong = err.name === 'OperationError';
    $('lock-msg').textContent = wrong ? "Ce n'est pas le bon mot de passe." : "Impossible d'ouvrir tes mots. Vérifie la connexion.";
    $('lock-form').classList.remove('shake');
    void $('lock-form').offsetWidth;
    $('lock-form').classList.add('shake');
  } finally {
    $('enter').disabled = false;
  }
});

$('lock-again').addEventListener('click', () => {
  store.drop(KEY_STORE);
  aesKey = null;
  library = { episodes: [] };
  showLock();
  scrollTo(0, 0);
});

// ---------- Start ----------

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const saved = store.get(KEY_STORE);
  if (!saved) return showLock();
  try {
    await useKey(saved);
    library = await loadLibrary();
    opened();
  } catch (err) {
    if (err.name === 'OperationError') store.drop(KEY_STORE); // passcode changed: ask again
    showLock(err.name === 'OperationError' ? '' : "Impossible d'ouvrir tes mots. Vérifie la connexion.");
  }
})();
