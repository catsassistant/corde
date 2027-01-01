/* Corde — interfaccia. Funziona dentro claude.ai (dati nel db dell'artifact, registrazioni caricate)
   e fuori (dati sul telefono, microfono dal vivo). */
{
const C = window.Corde;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const wait = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const dayStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 864e5);
const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return dayStr(d); };
const pct = x => x == null ? '–' : Math.round(x * 100) + '%';
const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
function toast(msg, ms = 3200) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), ms); }
function setStatus(t) { $('status').textContent = t; }

/* ---------------- Archivio: db di claude.ai oppure IndexedDB sul telefono ---------------- */
const Store = {
  mode: 'locale', db: null, idb: null, queue: {},
  async init() {
    if (window.claude && typeof window.claude.use === 'function') {
      setStatus('Collegamento all\'archivio…');
      const db = await Promise.race([window.claude.use('db').catch(() => null), wait(15000).then(() => null)]);
      if (db) { this.db = db; this.mode = 'claude'; return; }
    }
    this.idb = await new Promise(res => {
      try {
        const r = indexedDB.open('corde', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result); r.onerror = () => res(null);
      } catch { res(null); }
    });
  },
  _tx(mode, fn) {
    return new Promise((res, rej) => {
      if (!this.idb) return res(fn ? fn(null) : null);
      const tx = this.idb.transaction('kv', mode), st = tx.objectStore('kv'); let out;
      const req = fn(st); if (req) req.onsuccess = () => out = req.result;
      tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
    });
  },
  async get(path) {
    if (this.db) { const s = await this.db.doc(path).get(); return s.exists ? JSON.parse(JSON.stringify(s.data())) : null; }
    if (!this.idb) { try { return JSON.parse(localStorage.getItem('corde:' + path)); } catch { return null; } }
    return (await this._tx('readonly', st => st.get(path))) || null;
  },
  set(path, data) { // una scrittura alla volta per documento
    const run = async () => {
      if (this.db) return this.db.doc(path).set(data);
      if (!this.idb) { try { localStorage.setItem('corde:' + path, JSON.stringify(data)); } catch {} return; }
      return this._tx('readwrite', st => st.put(data, path));
    };
    const p = (this.queue[path] || Promise.resolve()).then(run, run);
    this.queue[path] = p.catch(() => {});
    return p;
  },
  async del(path) {
    if (this.db) return this.db.doc(path).delete();
    if (!this.idb) { localStorage.removeItem('corde:' + path); return; }
    return this._tx('readwrite', st => st.delete(path));
  },
  async list(col) {
    if (this.db) { const s = await this.db.collection(col).get(); return s.docs.map(d => ({ id: d.id, ...JSON.parse(JSON.stringify(d.data())) })); }
    if (!this.idb) {
      const out = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('corde:' + col + '/')) out.push({ id: k.split('/').pop(), ...JSON.parse(localStorage.getItem(k)) }); }
      return out;
    }
    const keys = await this._tx('readonly', st => st.getAllKeys());
    const out = [];
    for (const k of keys || []) if (String(k).startsWith(col + '/') && String(k).split('/').length === col.split('/').length + 1) out.push({ id: String(k).split('/').pop(), ...(await this.get(k)) });
    return out;
  }
};

/* testo compresso e spezzato (i documenti hanno un limite di 256 KiB) */
async function packText(text) {
  try {
    const gz = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    let s = ''; const u = new Uint8Array(gz); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return { enc: 'gzip64', data: btoa(s) };
  } catch { return { enc: 'raw', data: text }; }
}
async function unpackText(enc, data) {
  if (enc === 'raw') return data;
  const bin = atob(data), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
const CHUNK = 180000;
async function saveScoreFile(id, kind, text) {
  const p = await packText(text);
  const parts = []; for (let i = 0; i < p.data.length; i += CHUNK) parts.push(p.data.slice(i, i + CHUNK));
  for (let i = 0; i < parts.length; i++) await Store.set(`spartiti/${id}~${i}`, { d: parts[i] });
  await Store.set(`spartiti/${id}`, { kind, enc: p.enc, n: parts.length });
}
async function loadScoreFile(id) {
  const meta = await Store.get(`spartiti/${id}`); if (!meta) return null;
  let s = ''; for (let i = 0; i < meta.n; i++) { const c = await Store.get(`spartiti/${id}~${i}`); if (!c) throw new Error('Spartito incompleto'); s += c.d; }
  return { kind: meta.kind, text: await unpackText(meta.enc, s) };
}

/* ---------------- Dati in memoria ---------------- */
const S = { brani: [], es: C.exercises(), pd: C.pieces(), gi: [], sess: {}, loaded: false };
const monthKey = (d = dayStr()) => d.slice(0, 7);
async function loadMonth(k) { if (!S.sess[k]) S.sess[k] = (await Store.get('sessioni/' + k)) || { voci: [], minuti: {} }; return S.sess[k]; }
async function loadAll() {
  const all = await Store.list('brani');
  S.brani = all;
  const now = dayStr(); await loadMonth(monthKey(now)); await loadMonth(monthKey(addDays(now, -31)));
  S.loaded = true;
}
const brano = id => S.brani.find(b => b.id === id);
const esercizio = id => S.es.find(e => e.id === id) || S.pd.find(e => e.id === id) || S.gi.find(e => e.id === id);
function allSessions() { return Object.values(S.sess).flatMap(m => m.voci || []).sort((a, b) => b.quando.localeCompare(a.quando)); }
function minutesOn(day) { const m = S.sess[monthKey(day)]; return (m && m.minuti && m.minuti[day]) || 0; }

/* ---------------- Navigazione ---------------- */
// 3 schede in basso (Suona, Brani, Esercizi), Progressi in alto a destra; "#brani/st=studio" apre il catalogo già filtrato
const views = ['oggi', 'brani', 'esercizi', 'diario', 'studio'];
const TITOLI = { oggi: 'Suona', brani: 'Brani', esercizi: 'Esercizi', diario: 'Progressi', studio: 'In leggio' };
function hashParams(h) { const i = h.indexOf('/'); const p = {}; if (i >= 0) for (const kv of h.slice(i + 1).split('&')) { const [k, v] = kv.split('='); if (k) p[decodeURIComponent(k)] = decodeURIComponent(v || ''); } return p; }
function route() {
  const h = (location.hash || '#oggi').slice(1), base = h.split('/')[0];
  let v = h.startsWith('brano-') ? 'studio' : (views.includes(base) ? base : 'oggi');
  views.forEach(x => $('v-' + x).classList.toggle('on', x === v));
  const tab = v === 'studio' ? (/^brano-(es|gi)-/.test(h) ? 'esercizi' : Studio.da || 'brani') : v;
  document.querySelectorAll('#tabs a').forEach(a => { if (a.getAttribute('href') === '#' + tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (v === 'diario') $('progBtn').setAttribute('aria-current', 'page'); else $('progBtn').removeAttribute('aria-current');
  $('vTitolo').textContent = TITOLI[v];
  if (v !== 'studio') { Studio.leave(); Studio.da = v === 'oggi' ? 'oggi' : v === 'esercizi' ? 'esercizi' : 'brani'; }
  if (!S.loaded) return;
  const p = hashParams(h);
  if (v === 'oggi') renderOggi();
  if (v === 'brani') { Catalogo.filtri(p); renderBrani(); }
  if (v === 'esercizi') { if (p.mano) Esercizi.mano = p.mano; renderEsercizi(); }
  if (v === 'diario') renderDiario();
  if (v === 'studio') Studio.open(h.slice(6));
  aggiornaProg();
  window.scrollTo(0, 0);
}
addEventListener('hashchange', route);

/* ---------------- Stato di un pezzo: calcolato dalle prove, correggibile a mano ----------------
   nuovo: mai suonato · bene: l'ultima prova ha >= 90% di note giuste ad almeno il 90% della velocità obiettivo
   (o segnato "imparato"), e non è scaduto il ripasso · ripasso: era "bene" ma sono passati più di 21 giorni
   o più di 3 giorni dalla data del ripasso · studio: tutto il resto. La correzione a mano vale fino alla prova dopo. */
const STATI = { nuovo: 'Mai suonato', studio: 'In studio', bene: 'La suono bene', ripasso: 'Da ripassare' };
function statoDi(d, target) {
  d = d || {};
  if (d.statoManuale && STATI[d.statoManuale]) return d.statoManuale;
  if (!d.ultima) return d.stato === 'imparato' ? 'bene' : d.stato === 'in studio' ? 'studio' : 'nuovo';
  const obi = target || d.bpmObiettivo || 0;
  const raggiunto = d.stato === 'imparato' || (d.riusciteDiFila || 0) > 0 || (d.acc >= .9 && (!obi || (d.bpm || 0) >= obi * .9));
  if (!raggiunto) return 'studio';
  const oggi = dayStr();
  return daysBetween(d.ultima, oggi) > 21 || (d.prossimo && daysBetween(d.prossimo, oggi) > 3) ? 'ripasso' : 'bene';
}
const badge = k => `<span class="st st-${k}">${STATI[k]}</span>`;

/* ---------------- Suona (home): continua, scorciatoie, piano di oggi ---------------- */
function ago(day) { if (!day) return 'mai suonato'; const n = daysBetween(day, dayStr()); return n <= 0 ? 'oggi' : n === 1 ? 'ieri' : `${n} giorni fa`; }
function lastSessionOf(id) { return allSessions().find(s => s.brano === id); }
function plan(durata) {
  const today = dayStr();
  const warm = Math.max(5, Math.round(durata * 0.2)), met = Math.round(durata * 0.45), rep = durata - warm - met;
  const steps = [];
  // riscaldamento: l'esercizio fatto meno di recente (livello 1 prima)
  const esState = S.es.map(e => ({ e, last: (brano(e.id) || {}).ultima || '0000' }));
  esState.sort((a, b) => a.last.localeCompare(b.last) || a.e.livello - b.e.livello);
  const ex = esState[0].e, exS = brano(ex.id);
  steps.push({ min: warm, tipo: 'Riscaldamento', id: ex.id, titolo: ex.titolo, testo: exS && exS.bpm ? `Ultima volta ${exS.bpm} bpm con ${pct(exS.acc)} di note giuste.` : ex.scopo, bpm: exS && exS.acc >= .9 ? Math.min(160, (exS.bpm || ex.tempo) + 4) : ex.tempo });
  // metodo: il brano in studio, altrimenti il prossimo da iniziare
  const metodo = S.brani.filter(b => b.categoria === 'metodo').sort((a, b) => (a.ordine || 999) - (b.ordine || 999) || a.titolo.localeCompare(b.titolo));
  const cur = metodo.find(b => b.stato === 'in studio') || metodo.find(b => b.stato !== 'imparato');
  if (cur) {
    const weak = weakRange(cur);
    steps.push({ min: met, tipo: 'Metodo', id: cur.id, titolo: cur.titolo, range: weak, bpm: weak ? Math.round((cur.bpm || cur.bpmObiettivo || 60) * 0.85) : null,
      testo: (cur.lezione || cur.origine) && !weak ? (() => { const n = [1, 2, 3, 4].find(k => !(cur.lezione || {})[k]) || 4; return `Lezione guidata: passo ${n} di 4 (${['ascolta', 'al tuo passo', 'col metronomo lento', 'a velocità'][n - 1]}).`; })() : weak ? `Prima le battute ${weak[0] + 1}–${weak[1] + 1}, le più deboli dell'ultima volta, poi tutto il brano.` : (cur.ultima ? `Tutto il brano, punta a ${cur.bpmObiettivo || 60} bpm.` : 'Prima ascoltalo, poi suonalo lento, una sezione alla volta.') });
  } else steps.push({ min: met, tipo: 'Metodo', titolo: 'Carica il metodo', testo: 'Carica le lezioni del Carulli o dell\'Aguado nella sezione Brani: da lì preparo il percorso.', link: '#brani' });
  // repertorio: quello in scadenza, altrimenti il più vecchio
  const reps = S.brani.filter(b => b.categoria === 'repertorio' && !b.id.startsWith('pd-'));
  if (reps.length) {
    reps.sort((a, b) => (a.prossimo || '0000').localeCompare(b.prossimo || '0000') || (a.ultima || '0000').localeCompare(b.ultima || '0000'));
    const r = reps[0], weak = weakRange(r);
    steps.push({ min: rep, tipo: 'Repertorio', id: r.id, titolo: r.titolo, range: weak, testo: r.ultima ? (weak ? `Ripassa le battute ${weak[0] + 1}–${weak[1] + 1}, poi suonalo tutto una volta.` : 'Suonalo tutto, dall\'inizio alla fine, senza fermarti.') : 'Primo incontro: ascoltalo e leggi la prima sezione.' });
  } else steps.push({ min: rep, tipo: 'Repertorio', titolo: 'Aggiungi un brano', testo: 'Cavatina, Chi mai, He\'s a Pirate…: carica lo spartito in Brani.', link: '#brani' });
  const done = new Set(allSessions().filter(s => s.quando.slice(0, 10) === today).map(s => s.brano));
  steps.forEach(s => s.done = s.id && done.has(s.id));
  return steps;
}
function weakRange(b) {
  if (!b.battute) return null;
  const arr = Object.entries(b.battute).map(([m, a]) => [+m, a]).sort((x, y) => x[0] - y[0]);
  let worst = null; for (const [m, a] of arr) if (a < 0.8 && (!worst || a < worst[1])) worst = [m, a];
  if (!worst) return null;
  return [Math.max(0, worst[0] - 1), worst[0] + 1];
}
function streak() {
  let n = 0, d = dayStr();
  if (!minutesOn(d) && !allSessions().some(s => s.quando.startsWith(d))) d = addDays(d, -1);
  while (minutesOn(d) || allSessions().some(s => s.quando.startsWith(d))) { n++; d = addDays(d, -1); }
  return n;
}

async function renderOggi() {
  const last = allSessions()[0], lb = last && (brano(last.brano) || {});
  $('contCard').classList.toggle('hide', !last);
  if (last) {
    $('contT').textContent = last.titolo;
    $('contS').textContent = [pct(last.acc) + ' di note giuste', last.bpm ? last.bpm + ' bpm' : '', ago(last.giorno || last.quando.slice(0, 10))].filter(Boolean).join(' · ');
    $('contCard').href = '#brano-' + last.brano;
  }
  const dur = +$('durata').value, steps = plan(dur), tutti = steps.every(s => s.done);
  $('pianoVai').textContent = tutti ? 'Piano di oggi fatto: rivedilo' : `Piano di oggi, ${dur} minuti: comincia`;
  const vaiStep = s => { if (s.link) { location.hash = s.link; return; } Studio.preset = { range: s.range || null, bpm: s.bpm || null }; location.hash = '#brano-' + s.id; };
  $('pianoVai').onclick = () => { const s = steps.find(x => !x.done); if (s) vaiStep(s); else $('pianoDet').open = true; };
  $('steps').innerHTML = steps.map((s, i) => `<div class="step${s.done ? ' done' : ''}"><div class="min">${s.min}<small>min</small></div><div><div class="small mute">${esc(s.tipo)}${s.done ? ' · fatto' : ''}</div><h3>${esc(s.titolo)}</h3><div class="small">${esc(s.testo)}</div></div><button class="btn${i === steps.findIndex(x => !x.done) ? ' main' : ''}" data-step="${i}">${s.link ? 'Vai' : 'Inizia'}</button></div>`).join('');
  $('steps').querySelectorAll('[data-step]').forEach(b => b.onclick = () => vaiStep(steps[+b.dataset.step]));
  // scorciatoie: ognuna apre la vista già filtrata, col conteggio
  const cat = await Catalogo.tutti(), n = k => cat.filter(x => x.stato === k).length, film = cat.filter(x => x.genere === 'Film e giochi');
  const gi = Giuliani.conta(), pl = (k, u, p) => `${k} ${k === 1 ? u : p}`;
  const tiles = [
    ['t-giallo', 'In studio', pl(n('studio'), 'brano', 'brani'), '#brani/st=studio'],
    ['t-rosa', 'Da ripassare', pl(n('ripasso'), 'brano', 'brani'), '#brani/st=ripasso'],
    ['t-verde', 'Mai suonati', pl(n('nuovo'), 'brano', 'brani'), '#brani/st=nuovo'],
    ['t-lilla', 'Arpeggi Giuliani', gi.dati ? `${gi.bene} di 120 puliti` : '120 arpeggi', '#esercizi/mano=dx'],
    ['', 'Mano sinistra', 'scale, legati, cambi', '#esercizi/mano=sx'],
    ['', 'Film e giochi', film.length ? pl(film.length, 'brano', 'brani') : 'nessuno ancora', '#brani/gen=Film e giochi']];
  $('tiles').innerHTML = tiles.map(([c, t, s, h]) => `<a class="tile ${c}" href="${esc(h)}"><b>${esc(t)}</b><span>${esc(s)}</span></a>`).join('');
}
$('durata').onchange = () => { try { localStorage.setItem('corde:durata', $('durata').value); } catch {} renderOggi(); };
try { const v = localStorage.getItem('corde:durata'); if (v) $('durata').value = v; } catch {}
async function aggiornaProg() {
  try { const cat = await Catalogo.tutti(); $('progN').textContent = cat.filter(x => x.stato === 'bene').length + Giuliani.conta().bene; } catch {}
}

/* ---------------- Brani: un solo catalogo (pronti + libreria + repo privato + caricati) ---------------- */
const GENERI = ['Classica', 'Film e giochi', 'Pop e rock'];
function genereDi(b) {
  if (b.genere && GENERI.includes(b.genere)) return b.genere;
  const t = ((b.titolo || '') + ' ' + (b.autore || '')).toLowerCase();
  if (/zanarkand|final fantasy|uematsu|pirat|chi mai|cavatina|morricone|hisaishi|totoro|zelda|nuovo cinema|padrino|godfather|schindler|interstellar|amelie|harry potter|star wars|game of thrones/.test(t)) return 'Film e giochi';
  if (b.categoria === 'metodo' || b.categoria === 'libreria' || /carulli|aguado|carcassi|\bsor\b|giuliani|tarrega|t[aá]rrega|bach|pachelbel|beethoven|mozart|vivaldi|villa-lobos|barrios|dowland|anonimo|canon/.test(t)) return 'Classica';
  return b.origine === 'repo' || b.aggiunto ? 'Pop e rock' : 'Classica';
}
// difficoltà stimata dallo spartito, se non è scritta: tasto più alto, note per battito, note insieme
function stimaLivello(sc) {
  const ns = sc.notes; if (!ns.length) return 1;
  const maxF = Math.max(0, ...ns.map(n => n.fret >= 0 ? n.fret : 0)), q = Math.max(1, ns[ns.length - 1].startQ);
  const on = new Map(); for (const n of ns) on.set(Math.round(n.startQ * 48), (on.get(Math.round(n.startQ * 48)) || 0) + 1);
  const dens = ns.length / q, insieme = [...on.values()].filter(v => v > 1).length / on.size;
  return Math.max(1, Math.min(5, 1 + (maxF > 4) + (maxF > 8) + (dens > 2.2) + (insieme > .35 && dens > 1.5)));
}
const Catalogo = {
  st: 'tutti', gen: '', lv: 0, q: '', quanti: 40,
  filtri(p) { if (p && Object.keys(p).length) { this.st = p.st || 'tutti'; this.gen = p.gen || ''; this.lv = +p.lv || 0; this.q = p.q || ''; this.quanti = 40; $('bq').value = this.q; } },
  async tutti() {
    let lib = []; try { lib = await Lib.carica(); } catch {}
    const out = [], visti = new Set(), metti = x => { if (visti.has(x.id)) return; visti.add(x.id); const d = brano(x.id) || {}; out.push({ ...x, d, stato: statoDi(d, x.target), ultima: d.ultima || '' }); };
    for (const e of S.pd) metti({ id: e.id, titolo: e.titolo, autore: e.autore, genere: 'Classica', livello: e.livello, fonte: 'Pronto', target: e.tempo + 20 });
    for (const b of S.brani) if (!/^(es|pd|gi|lib)-/.test(b.id)) metti({ id: b.id, titolo: b.titolo, autore: b.autore || '', genere: genereDi(b), livello: +b.livello || null, fonte: b.origine === 'repo' ? 'Repo privato' : b.categoria === 'metodo' ? 'Metodo' : 'Caricato', target: b.bpmObiettivo });
    for (const e of lib) metti({ id: e.id, titolo: e.titolo, autore: e.autore, genere: 'Classica', livello: e.livello, fonte: 'Libreria', target: e.tempo + 20, arp: e.arp });
    return out;
  }
};
function chipsHtml(box, opts, cur, onPick) {
  $(box).innerHTML = opts.map(([k, l]) => `<button type="button" class="chip" aria-pressed="${String(k) === String(cur)}" data-k="${esc(k)}">${esc(l)}</button>`).join('');
  $(box).querySelectorAll('[data-k]').forEach(b => b.onclick = () => onPick(b.dataset.k));
}
function itemHtml(x) {
  const sub = [x.autore, x.livello ? 'difficoltà ' + x.livello : '', x.fonte !== 'Libreria' && x.fonte !== 'Pronto' ? x.fonte : '', x.ultima ? ago(x.ultima) : ''].filter(Boolean).join(' · ');
  return `<button type="button" class="item" data-id="${esc(x.id)}"><span><b>${esc(x.titolo)}</b><br><span class="s">${esc(sub)}</span></span>${badge(x.stato)}</button>`;
}
async function renderBrani() {
  const C_ = Catalogo, rifai = () => { C_.quanti = 40; renderBrani(); };
  chipsHtml('bSt', [['tutti', 'Tutti'], ['nuovo', 'Mai suonati'], ['studio', 'In studio'], ['bene', 'Li suono bene'], ['ripasso', 'Da ripassare']], C_.st, k => { C_.st = k; rifai(); });
  chipsHtml('bGen', [['', 'Ogni genere'], ...GENERI.map(g => [g, g])], C_.gen, k => { C_.gen = k; rifai(); });
  chipsHtml('bLiv', [[0, 'Tutte'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']], C_.lv, k => { C_.lv = +k; rifai(); });
  $('bLiv').insertAdjacentHTML('afterbegin', '<span class="lab">Difficoltà</span>');
  const cat = await C_.tutti(), q = Suona.parole(C_.q).join(' ');
  const L = cat.filter(x => (C_.st === 'tutti' || x.stato === C_.st) && (!C_.gen || x.genere === C_.gen) && (!C_.lv || x.livello === C_.lv) && (!q || Suona.parole(x.titolo + ' ' + x.autore).join(' ').includes(q)));
  L.sort((a, b) => b.ultima.localeCompare(a.ultima) || (a.livello || 9) - (b.livello || 9) || a.titolo.localeCompare(b.titolo, 'it'));
  $('bCount').textContent = `${L.length} di ${cat.length}`;
  const box = $('bList'), piu = $('bPiu'); piu.innerHTML = '';
  if (!L.length) box.innerHTML = `<div class="card"><h3>Niente qui</h3><p class="small mute">${cat.length ? 'Prova a togliere un filtro o a cercare un\'altra parola.' : 'Carica il primo spartito qui sotto.'}</p></div>`;
  else if (L.length > 40 && !q) {
    // tanti pezzi: sezioni richiudibili per autore (i suonati di recente restano in cima, fuori dalle sezioni)
    const recenti = L.filter(x => x.ultima).slice(0, 6), resto = L.filter(x => !recenti.includes(x)), per = new Map();
    for (const x of resto) { const a = (x.autore || 'Senza autore').replace(/\s*\(.*\)$/, ''); if (!per.has(a)) per.set(a, []); per.get(a).push(x); }
    const gruppi = [...per.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'it'));
    box.innerHTML = (recenti.length ? `<h3 class="small mute" style="margin:4px 0 0">Suonati di recente</h3>${recenti.map(itemHtml).join('')}` : '')
      + gruppi.map(([a, l]) => `<details class="grp"><summary>${esc(a)} <span class="cnt">${l.length}</span></summary><div class="lista">${l.sort((x, y) => (x.livello || 9) - (y.livello || 9) || x.titolo.localeCompare(y.titolo, 'it')).map(itemHtml).join('')}</div></details>`).join('');
  } else {
    box.innerHTML = L.slice(0, C_.quanti).map(itemHtml).join('');
    if (L.length > C_.quanti) { piu.innerHTML = `<button class="btn" type="button">Mostra altri ${Math.min(40, L.length - C_.quanti)}</button>`; piu.firstChild.onclick = () => { C_.quanti += 40; renderBrani(); }; }
  }
  box.onclick = e => { const b = e.target.closest('[data-id]'); if (b) apri(b.dataset.id); };
}
// tocco su un pezzo = subito il leggio (la libreria la prima volta scarica lo spartito)
function apri(id) { if (id.startsWith('lib-') && !brano(id)) Suona.vai({ id }, false); else location.hash = '#brano-' + id; }
// la scheda Brani riparte dal catalogo intero; "Indietro" dal leggio invece tiene i filtri
document.querySelector('#tabs a[href="#brani"]').addEventListener('click', () => { Object.assign(Catalogo, { st: 'tutti', gen: '', lv: 0, q: '', quanti: 40 }); $('bq').value = ''; });
let bqT = null;
$('bq').oninput = () => { clearTimeout(bqT); bqT = setTimeout(() => { Catalogo.q = $('bq').value; Catalogo.quanti = 40; renderBrani(); }, 150); };
const drop = $('drop');
['dragover', 'dragenter'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => importFiles([...e.dataTransfer.files]));
$('fileScore').onchange = e => { importFiles([...e.target.files]); e.target.value = ''; };

async function readScoreFile(file) {
  const buf = await file.arrayBuffer(), u = new Uint8Array(buf);
  if (u[0] === 0x4d && u[1] === 0x54 && u[2] === 0x68 && u[3] === 0x64) {
    const b64 = btoa(Array.from(u, c => String.fromCharCode(c)).join(''));
    return { kind: 'midi', text: b64, score: C.parseMIDI(buf) };
  }
  let text;
  if (u[0] === 0x50 && u[1] === 0x4b) text = await C.unzipFirstXML(buf);
  else text = new TextDecoder().decode(u);
  if (/<score-timewise/.test(text)) throw new Error('Formato "timewise": esportalo come MusicXML normale (partwise)');
  return { kind: 'musicxml', text, score: C.parseMusicXML(text) };
}
async function importFiles(files) {
  for (const f of files) {
    try {
      setStatus('Leggo ' + f.name + '…');
      const r = await readScoreFile(f);
      const base = f.name.replace(/\.(mxl|musicxml|xml|midi?)$/i, '').replace(/[_]+/g, ' ');
      const titolo = r.score.title || base;
      const autore = r.score.composer || '';
      const metodo = /carulli|aguado|carcassi|sor\b|giuliani|metodo|method|studio|étude|etude|lezione/i.test(titolo + ' ' + autore + ' ' + base);
      const num = (base.match(/\d+/) || [])[0];
      const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      await saveScoreFile(id, r.kind, r.text);
      const doc = { titolo, autore, categoria: metodo ? 'metodo' : 'repertorio', ordine: metodo && num ? +num : null, stato: 'da iniziare', bpmObiettivo: Math.round(r.score.tempo) || 72, tipo: r.kind, aggiunto: dayStr(), battute: null, note: r.score.notes.length, misure: r.score.measures.length, livello: stimaLivello(r.score) };
      await Store.set('brani/' + id, doc);
      S.brani.push({ id, ...doc });
      toast(`Aggiunto: ${titolo} (${r.score.notes.length} note, ${r.score.measures.length} battute)`);
    } catch (err) { toast(`${f.name}: ${err.message || err}`, 6000); }
  }
  setStatus(statusText()); renderBrani();
}

/* ---------------- Esercizi: mano destra (Giuliani 120), mano sinistra, insieme ---------------- */
const Giuliani = {
  dati: null, fonte: '', pr: null,
  carica() { return this.pr || (this.pr = fetch('libreria/giuliani120.json').then(r => { if (!r.ok) throw new Error('arpeggi non raggiungibili'); return r.json(); })
    .then(d => { this.fonte = d.fonte || ''; this.dati = d.studi.map(st => C.giuliani(st, '')); S.gi = this.dati; return this.dati; }).catch(e => { this.pr = null; throw e; })); },
  conta() { let bene = 0, studio = 0; for (let n = 1; n <= 120; n++) { const k = statoDi(brano('gi-' + String(n).padStart(3, '0'))); if (k === 'bene') bene++; else if (k !== 'nuovo') studio++; } return { dati: !!this.dati, bene, studio }; }
};
const ES_MANO = id => /^es-(vuote|arpeggio)/.test(id) ? 'dx' : /^es-(scala|cromatico|legati)/.test(id) ? 'sx' : 'ins';
const Esercizi = { mano: 'dx', gruppo: 0 };
function esItem(e) { const d = brano(e.id) || {}, k = statoDi(d, e.tempo + 20); const sub = [`livello ${e.livello}`, d.acc != null ? pct(d.acc) + ' note giuste · ' + (d.bpm || e.tempo) + ' bpm' : 'parti da ' + e.tempo + ' bpm', d.ultima ? ago(d.ultima) : ''].filter(Boolean).join(' · ');
  return `<a class="item" href="#brano-${esc(e.id)}"><span><b>${esc(e.titolo)}</b><br><span class="s">${esc(e.scopo)}</span><br><span class="s">${esc(sub)}</span></span>${badge(k)}</a>`; }
async function renderEsercizi() {
  const m = Esercizi.mano;
  $('eMani').querySelectorAll('[data-mano]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mano === m)));
  $('eDx').classList.toggle('hide', m !== 'dx'); $('eSx').classList.toggle('hide', m !== 'sx'); $('eIns').classList.toggle('hide', m !== 'ins');
  $('eDxL').innerHTML = S.es.filter(e => ES_MANO(e.id) === 'dx').map(esItem).join('');
  $('eSxL').innerHTML = S.es.filter(e => ES_MANO(e.id) === 'sx').map(esItem).join('')
    + `<button type="button" class="item" id="eCambi"><span><b>Cambi di posizione</b><br><span class="s">Dai brani che studi: si apre l'ultimo e parte l'allenamento dei cambi</span></span></button>`;
  $('eInsL').innerHTML = S.es.filter(e => ES_MANO(e.id) === 'ins').map(esItem).join('');
  $('eCambi').onclick = () => { const u = allSessions().find(s => !/^(es|gi)-/.test(s.brano)); if (!u) { toast('Prima suona un brano: i cambi si prendono da lì.'); return; } Studio.dopo = 'cambi'; location.hash = '#brano-' + u.brano; };
  // griglia dei 120 arpeggi, a gruppi di 30, colorata per stato
  chipsHtml('giRange', [0, 1, 2, 3].map(i => [i, `${i * 30 + 1}–${i * 30 + 30}`]), Esercizi.gruppo, k => { Esercizi.gruppo = +k; renderEsercizi(); });
  let ok = true; try { await Giuliani.carica(); } catch { ok = false; }
  const g = Esercizi.gruppo;
  $('giGrid').innerHTML = Array.from({ length: 30 }, (_, j) => { const n = g * 30 + j + 1, id = 'gi-' + String(n).padStart(3, '0'), k = statoDi(brano(id)), e = ok && Giuliani.dati[n - 1];
    return `<button type="button" class="${k}" data-gi="${id}" ${ok ? '' : 'disabled'} aria-label="Arpeggio ${n}, ${STATI[k]}${e ? ', livello ' + e.grado : ''}">${n}</button>`; }).join('');
  $('giGrid').querySelectorAll('[data-gi]').forEach(b => b.onclick = () => { location.hash = '#brano-' + b.dataset.gi; });
  $('giNota').textContent = (ok ? '' : 'Gli arpeggi non si sono caricati: riprova con la rete. ') + 'Bianco: nuovo · giallo chiaro: in studio · verde chiaro: pulito · bordo rosato: da ripassare.' + (Giuliani.fonte ? ' ' + Giuliani.fonte + '.' : '');
}
$('eMani').querySelectorAll('[data-mano]').forEach(b => b.onclick = () => { Esercizi.mano = b.dataset.mano; renderEsercizi(); });
const STRINGS = [[6, 'Mi', 40], [5, 'La', 45], [4, 'Re', 50], [3, 'Sol', 55], [2, 'Si', 59], [1, 'Mi', 64]];
$('corde').innerHTML = STRINGS.map(([n, nm, m]) => `<button class="btn" data-m="${m}">${n}ª ${nm}</button>`).join('');
$('corde').querySelectorAll('button').forEach(b => b.onclick = () => Audio.note(+b.dataset.m));

/* ---------------- Audio: riproduzione ---------------- */
const Audio = {
  ctx: null, src: null,
  // motore audio nuovo di zecca: su Android quello vecchio puo' restare con l'orologio fermo
  nuovo() { this.stop(); const v = this.ctx; this.ctx = null; if (v) { try { v.close().catch(() => {}); } catch {} } return this.get(); },
  get() { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); if (this.ctx.state === 'suspended') this.ctx.resume(); return this.ctx; },
  play(f32, sr, onEnd) {
    const ctx = this.get(); this.stop();
    const b = ctx.createBuffer(1, f32.length, sr); b.copyToChannel(f32, 0);
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.onended = () => { if (this.src === s) { this.src = null; onEnd && onEnd(); } };
    s.start(); this.src = s; this.t0 = ctx.currentTime; return s;
  },
  stop() { if (this.src) { const s = this.src; this.src = null; try { s.stop(); } catch {} } },
  now() { return this.ctx ? this.ctx.currentTime - this.t0 : 0; },
  note(m) { const sr = 44100; this.play(C.renderNotes([{ midi: m, t: 0.02, d: 2.5, v: 0.6 }], sr, 3), sr); }
};

/* ---------------- Studio ---------------- */
const COLORS = { ok: '#2f6fd6', debole: '#d89a00', sbagliata: '#d23c2a', manca: '#d23c2a', late: '#8b4fc9' };
const Studio = {
  id: null, item: null, score: null, xml: null, osmd: null, view: 'spartito', result: null, recBlob: null, preset: null, fromEs: false,
  practiceSec: 0, practiceSaved: 0, lastActive: 0,
  async open(id) {
    if (this.id === id && this.score) { this.applyPreset(); return; }
    this.leave(); this.id = id; this.result = null; this.recBlob = null;
    $('risultati').classList.add('hide'); $('consiglioTxt').textContent = '';
    if (id.startsWith('gi-')) { try { await Giuliani.carica(); } catch {} if (this.id !== id) return; }
    const ex = esercizio(id); this.fromEs = !!ex;
    const isEs = /^(es|gi)-/.test(id);
    $('back').href = isEs ? '#esercizi' : this.da === 'oggi' ? '#oggi' : '#brani'; $('back').textContent = '‹ ' + (isEs ? 'Esercizi' : this.da === 'oggi' ? 'Suona' : 'Brani');
    $('modifica').classList.toggle('hide', !!ex);
    this.item = ex ? { id, titolo: ex.titolo, autore: ex.autore || 'Esercizio', bpmObiettivo: ex.tempo + 20, ...(brano(id) || {}) } : brano(id);
    if (!this.item) { $('sTitolo').textContent = 'Brano non trovato'; $('score').innerHTML = '<div class="msg">Questo brano non c\'è più.</div>'; return; }
    $('sTitolo').textContent = this.item.titolo;
    $('sSotto').textContent = [this.item.autore, this.item.ultima ? 'ultima prova ' + ago(this.item.ultima) : ''].filter(Boolean).join(' · ');
    $('score').innerHTML = '<div class="msg">Caricamento dello spartito…</div>';
    try {
      if (ex) { this.xml = ex.xml; this.score = C.parseMusicXML(ex.xml); }
      else {
        const f = await loadScoreFile(id); if (!f) throw new Error('Spartito non trovato nell\'archivio');
        if (f.kind === 'midi') { const bin = atob(f.text), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); this.xml = null; this.score = C.parseMIDI(u.buffer); }
        else { this.xml = f.text; this.score = C.parseMusicXML(f.text); }
      }
      if (this.id !== id) return;
      C.assignFrets(this.score.notes); this.xmlTab = null;
      { const b = brano(id); if (b && !b.livello && !ex) { b.livello = stimaLivello(this.score); const d = { ...b }; delete d.id; Store.set('brani/' + id, d).catch(() => {}); } }
      { const cd = C.capoDa(this.score.notes); this.capo = this.item.capo != null ? +this.item.capo : cd.capo; this.reCalante = cd.reCalante;
        const acc = [this.capo ? `Capo al ${this.capo}° tasto` : '', this.reCalante ? 'Re calante (6ª corda in Re)' : ''].filter(Boolean).join(' · ');
        if (acc) $('sSotto').textContent = [$('sSotto').textContent, acc].filter(Boolean).join(' · '); }
      this.posiz = C.posizioni(this.score, this.capo);
      $('liveSenzaCapoL').classList.toggle('hide', !(this.capo > 0)); $('liveSenzaCapoN').textContent = this.capo || '';
      Lezione.mostra();
      const nm = this.score.measures.length;
      $('da').max = $('a').max = nm; $('da').value = 1; $('a').value = nm;
      const bpm = Math.round(this.item.bpm || (ex ? ex.tempo : Math.min(this.score.tempo || 60, 72)));
      $('bpm').value = bpm; $('bpmLab').textContent = bpm;
      this.view = this.xml && window.opensheetmusicdisplay ? 'spartito' : 'tab';
      $('vista').classList.toggle('hide', !this.xml);
      await this.draw();
      this.applyPreset();
      if (this.item.ultimoRisultato) this.showStored(this.item.ultimoRisultato);
      if (this.dopo) { const d = this.dopo; this.dopo = null; setTimeout(() => $(d === 'tara' ? 'taraBtn' : 'cambiBtn').click(), 300); }
    } catch (err) { $('score').innerHTML = `<div class="msg">Non riesco ad aprire lo spartito: ${esc(err.message || err)}</div>`; }
    this.tick();
  },
  applyPreset() {
    const p = this.preset; this.preset = null; if (!p || !this.score) return;
    if (p.range) { $('da').value = p.range[0] + 1; $('a').value = Math.min(this.score.measures.length, p.range[1] + 1); }
    if (p.bpm) { $('bpm').value = p.bpm; $('bpmLab').textContent = p.bpm; }
  },
  leave() { Drill.stopAll(); Live.stop(true); this.stopAll(); this.savePractice(); this.id = null; this.score = null; if (this.timer) clearInterval(this.timer); this.timer = null; },
  range() { const n = this.score.measures.length; let a = Math.max(1, Math.min(n, +$('da').value || 1)), b = Math.max(a, Math.min(n, +$('a').value || n)); return (a === 1 && b === n) ? null : [a - 1, b - 1]; },
  async draw() {
    const box = $('score');
    $('vista').textContent = this.view === 'spartito' ? 'Solo tablatura' : 'Spartito + tablatura';
    if (this.view === 'spartito' && this.xml && window.opensheetmusicdisplay) {
      box.innerHTML = '';
      const div = document.createElement('div'); box.append(div);
      this.osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(div, { autoResize: true, backend: 'svg', drawTitle: true, drawComposer: true, drawPartNames: false, followCursor: true, cursorsOptions: [{ type: 0, color: '#d4a84b', alpha: 0.5, follow: true }] });
      this.osmd.EngravingRules.ColoringEnabled = true;
      if (this.xmlTab == null) { try { this.xmlTab = C.addTab(this.xml, this.score.notes); } catch (e) { console.warn('tab', e.message); this.xmlTab = this.xml; } }
      await this.osmd.load(this.xmlTab); // pentagramma con sotto la tablatura
      this.osmd.zoom = box.clientWidth < 600 ? 0.62 : 0.85;
      this.colorOsmd(false);
      this.osmd.render();
    } else { this.osmd = null; this.drawTab(); }
  },
  /* collega le note dello spartito disegnato alle note analizzate: battuta + istante + nome della nota */
  colorOsmd(render = true) {
    if (!this.osmd) return;
    const map = {};
    if (this.result) for (const n of this.result.notes) {
      const src = this.score.notes[n.ref]; if (!src) continue;
      const key = `${src.measure}|${Math.round(src.inMeasureQ * 96)}|${(((src.midiW % 12) + 12) % 12)}`;
      const prev = map[key];
      const sev = x => x.status === 'ok' ? (x.rhythm ? 1 : 0) : x.status === 'debole' ? 2 : 3;
      if (!prev || sev(n) > sev(prev)) map[key] = n;
    }
    const sm = this.osmd.Sheet.SourceMeasures;
    sm.forEach((m, mi) => m.VerticalSourceStaffEntryContainers.forEach(vc => vc.StaffEntries.forEach(se => se && se.VoiceEntries.forEach(ve => ve.Notes.forEach(note => {
      if (!note.Pitch) return;
      const p = note.Pitch, pc = ((p.FundamentalNote + Math.round(p.AccidentalHalfTones || 0)) % 12 + 12) % 12;
      const r = map[`${mi}|${Math.round(ve.Timestamp.RealValue * 4 * 96)}|${pc}`];
      note.NoteheadColor = r ? (r.status !== 'ok' ? COLORS[r.status] : r.rhythm ? COLORS.late : COLORS.ok) : undefined;
    })))));
    if (render) this.osmd.render();
  },
  drawTab() {
    const box = $('score'), sc = this.score;
    const W = Math.max(320, box.clientWidth - 16), mq = sc.beats * 4 / sc.beatType;
    const perRow = Math.max(1, Math.floor(W / Math.max(150, mq * 46))), mw = W / perRow, gap = 12, rowH = 6 * gap + 44;
    const res = {};
    if (this.result) for (const n of this.result.notes) { const p = res[n.ref]; if (!p || n.status !== 'ok' || n.rhythm) res[n.ref] = n; }
    const rows = Math.ceil(sc.measures.length / perRow);
    let svg = `<svg width="${W}" height="${rows * rowH + 10}" viewBox="0 0 ${W} ${rows * rowH + 10}" font-family="Figtree,sans-serif">`;
    sc.measures.forEach((m, i) => {
      const x0 = (i % perRow) * mw, y0 = Math.floor(i / perRow) * rowH + 22;
      for (let s = 0; s < 6; s++) svg += `<line x1="${x0}" x2="${x0 + mw}" y1="${y0 + s * gap}" y2="${y0 + s * gap}" stroke="#b9a48f" stroke-width="1"/>`;
      svg += `<line x1="${x0 + mw}" x2="${x0 + mw}" y1="${y0}" y2="${y0 + 5 * gap}" stroke="#6d5547"/><text x="${x0 + 3}" y="${y0 - 8}" font-size="12" fill="#6d5547">${esc(m.number)}${m.repStart ? ' 𝄆' : ''}${m.repEnd ? ' 𝄇' : ''}</text>`;
      for (const n of sc.notes.filter(n => n.measure === i)) {
        if (!n.string) continue;
        const x = x0 + 12 + (n.inMeasureQ / m.lenQ) * (mw - 24), y = y0 + (n.string - 1) * gap;
        const r = res[n.id], col = r ? (r.status !== 'ok' ? COLORS[r.status] : r.rhythm ? COLORS.late : COLORS.ok) : '#111';
        svg += `<rect x="${x - 7}" y="${y - 7}" width="14" height="14" fill="#fffdf7"/><text data-n="${n.id}" x="${x}" y="${y + 4.5}" font-size="13" font-weight="700" text-anchor="middle" fill="${col}">${n.fret}</text>`;
      }
    });
    box.innerHTML = `<div class="tab">${svg}</svg></div>`;
  },
  /* ----- ascolto ----- */
  playing: false,
  async play(solo) {
    if (!this.score) return;
    this.stopAll(); this.active(); this.solo = !!solo;
    const bpm = +$('bpm').value, spq = 60 / bpm, sr = 44100;
    const played = C.expand(this.score, $('ritornelli').checked, this.range());
    const beatQ = this.score.beatType === 8 && this.score.beats % 3 === 0 ? 1.5 : 4 / this.score.beatType;
    const pre = solo || $('clickOn').checked ? Math.round((this.score.beats * 4 / this.score.beatType) / beatQ) * beatQ * spq : 0.3;
    const ev = C.toEvents(played, bpm).map(e => ({ ...e, t: e.t + pre }));
    const total = pre + played.totalQ * spq;
    const out = solo ? new Float32Array(Math.ceil((total + 0.5) * sr)) : C.renderNotes(ev, sr, total);
    if (solo || $('clickOn').checked) for (let q = -pre / spq, i = 0; q < played.totalQ - 1e-6; q += beatQ, i++) C.click(out, sr, pre + q * spq, Math.abs(((q + 1e3 * this.score.beats) % (this.score.beats * 4 / this.score.beatType))) < 1e-6);
    this.playing = true; $('play').textContent = '❚❚ Pausa';
    if (solo) { $('soloPanel').classList.remove('hide'); $('soloVoto').classList.add('hide'); $('soloPos').dataset.k = ''; this.soloBpm = bpm; }
    Audio.play(out, sr, () => { this.playing = false; $('play').textContent = '▶ Ascolta'; this.cursorHide(); if (this.solo) this.soloEnd(); else { Lezione.ascoltato(); if ($('loop').checked) this.play(); } });
    this.cursorRun(played, pre, spq);
    if (solo) this.soloRun(played, pre, spq);
  },
  // senza microfono: la battuta in corso e la sua posizione, al ritmo del metronomo
  soloRun(played, pre, spq) {
    const P = this.posiz, step = () => {
      if (!this.playing || !this.solo) return;
      const q = (Audio.now() - pre) / spq; let k = 0;
      while (k + 1 < played.measures.length && played.measures[k + 1].startQ <= q) k++;
      const m = played.measures[k].measure, num = this.score.measures[m].number;
      $('soloBar').textContent = q < 0 ? 'Pronto…' : 'Battuta ' + num;
      $('soloInfo').textContent = `${this.soloBpm} bpm`;
      if (P && P[m]) { let nx = null; for (let j = k + 1; j < played.measures.length; j++) { const z = P[played.measures[j].measure]; if (z && z.chiave !== P[m].chiave) { nx = z; break; } } posHtml($('soloPos'), P[m], nx); }
      this.soloRaf = requestAnimationFrame(step);
    };
    this.soloRaf = requestAnimationFrame(step);
  },
  soloEnd() { $('soloBar').textContent = "Com'è andata?"; $('soloVoto').classList.remove('hide'); },
  async soloVoto(ok) {
    const today = dayStr(), it = this.item, old = brano(this.id) || {}, target = it.bpmObiettivo || 60, bpm = this.soloBpm || +$('bpm').value;
    const reached = ok && bpm >= target - 2;
    let intervallo = old.intervallo || 1; intervallo = reached ? Math.min(21, intervallo * 2) : ok ? intervallo : 1;
    const doc = { ...old, titolo: it.titolo, autore: it.autore || '', categoria: old.categoria || (this.id.startsWith('es-') ? 'esercizio' : 'repertorio'), stato: old.stato === 'da iniziare' || !old.stato ? 'in studio' : old.stato,
      bpmObiettivo: it.bpmObiettivo, ultima: today, bpm, intervallo, prossimo: addDays(today, intervallo), riusciteDiFila: reached ? (old.riusciteDiFila || 0) + 1 : 0, autovalutazione: ok ? 'fatto' : 'da rifare' };
    delete doc.id;
    await Store.set('brani/' + this.id, doc);
    const i = S.brani.findIndex(b => b.id === this.id); if (i >= 0) S.brani[i] = { id: this.id, ...doc }; else S.brani.push({ id: this.id, ...doc });
    this.item = { ...this.item, ...doc };
    const mk = monthKey(today), month = await Store.get('sessioni/' + mk) || { voci: [], minuti: {} }, r = this.range();
    month.voci.push({ quando: localStamp(), giorno: today, brano: this.id, titolo: it.titolo, battute: r ? `${r[0] + 1}-${r[1] + 1}` : 'tutto', acc: null, ritmo: null, bpm, regolarita: null, secondi: null, deboli: [], autovalutazione: ok ? 'fatto' : 'da rifare' });
    await Store.set('sessioni/' + mk, month); S.sess[mk] = month;
    toast(ok ? (reached ? 'Segnato: pulita a velocità piena.' : `Segnato. Prossima volta prova a ${Math.min(target, bpm + 4)} bpm.`) : 'Segnato da rifare: domani lo ritrovi nel piano.');
    $('soloPanel').classList.add('hide');
    if (ok) { try { await Lezione.fatto(bpm); } catch (e) { console.warn('lezione', e.message); } }
  },
  stopAll() { if (this.solo && this.playing) { this.playing = false; Audio.stop(); this.cursorHide(); this.soloEnd(); return; } this.playing = false; Audio.stop(); $('play').textContent = '▶ Ascolta'; this.cursorHide(); if (this.raf) cancelAnimationFrame(this.raf); },
  cursorHide() { try { this.osmd && this.osmd.cursor.hide(); } catch {} },
  cursorStops(played) {
    const cur = this.osmd.cursor; cur.reset();
    const stops = []; let k = 0, guard = 0;
    while (!cur.Iterator.EndReached && guard++ < 20000) {
      const mi = cur.Iterator.CurrentMeasureIndex, ts = cur.Iterator.currentTimeStamp.RealValue * 4;
      const inM = ts - this.score.measures[mi].startQ;
      while (k < played.measures.length && played.measures[k].measure !== mi) k++;
      stops.push(k < played.measures.length ? played.measures[k].startQ + Math.max(0, inM) : null);
      cur.next();
      if (!cur.Iterator.EndReached && cur.Iterator.CurrentMeasureIndex < mi && k < played.measures.length) k++;
    }
    cur.reset();
    return stops;
  },
  /* elementi SVG disegnati per ogni attacco (battuta|istante), pentagramma e tablatura */
  noteEls() {
    const map = {};
    if (this.osmd) {
      try {
        this.osmd.GraphicSheet.MeasureList.forEach((staves, mi) => (staves || []).forEach(gm => gm && gm.staffEntries.forEach(se => {
          const ts = se.relInMeasureTimestamp ? se.relInMeasureTimestamp.RealValue : se.sourceStaffEntry.Timestamp.RealValue;
          const key = mi + '|' + Math.round(ts * 4 * 96);
          se.graphicalVoiceEntries.forEach(gve => gve.notes.forEach(gn => { const el = gn.getSVGGElement && gn.getSVGGElement(); if (el) (map[key] = map[key] || []).push(el); }));
        })));
      } catch (e) { console.warn('note svg', e); }
    } else {
      $('score').querySelectorAll('text[data-n]').forEach(t => { const n = this.score.notes[+t.dataset.n]; const key = n.measure + '|' + Math.round(n.inMeasureQ * 96); (map[key] = map[key] || []).push(t); });
    }
    return map;
  },
  paint(els, col) {
    for (const el of els || []) {
      const parts = el.tagName === 'text' ? [el] : el.querySelectorAll('path,text');
      for (const c of parts) {
        if (c.tagName === 'rect' && c.getAttribute('fill') === '#fffdf7') continue;
        if (!c.dataset.f0) { c.dataset.f0 = c.getAttribute('fill') || ''; c.dataset.s0 = c.getAttribute('stroke') || ''; }
        if (col == null) { c.dataset.f0 ? c.setAttribute('fill', c.dataset.f0) : c.removeAttribute('fill'); c.dataset.s0 ? c.setAttribute('stroke', c.dataset.s0) : c.removeAttribute('stroke'); continue; }
        if (c.getAttribute('fill') !== 'none') c.setAttribute('fill', col);
        if (c.getAttribute('stroke') && c.getAttribute('stroke') !== 'none') c.setAttribute('stroke', col);
      }
    }
  },
  cursorRun(played, pre, spq) {
    const o = this.osmd; if (!o) return;
    try {
      const cur = o.cursor; cur.show(); cur.reset();
      // fermate del cursore, collegate all'ordine di esecuzione (ritornelli compresi)
      const stops = []; let k = 0, guard = 0;
      while (!cur.Iterator.EndReached && guard++ < 20000) {
        const mi = cur.Iterator.CurrentMeasureIndex, ts = cur.Iterator.currentTimeStamp.RealValue * 4;
        const inM = ts - this.score.measures[mi].startQ;
        while (k < played.measures.length && played.measures[k].measure !== mi) k++;
        stops.push(k < played.measures.length ? played.measures[k].startQ + Math.max(0, inM) : null);
        cur.next();
        if (!cur.Iterator.EndReached && cur.Iterator.CurrentMeasureIndex < mi && k < played.measures.length) k++;
      }
      cur.reset(); let pos = 0;
      while (pos < stops.length && stops[pos] == null) { cur.next(); pos++; }
      const step = () => {
        if (!this.playing) return;
        const q = (Audio.now() - pre) / spq;
        while (pos + 1 < stops.length && (stops[pos + 1] == null || stops[pos + 1] <= q)) { cur.next(); pos++; }
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    } catch (e) { console.warn('cursore', e); }
  },
  /* ----- registrazione ----- */
  async record() {
    if (this.rec) { this.rec.stop(); return; }
    this.stopAll(); this.active();
    let stream;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch {
      avviso(inClaude() ? 'Qui dentro claude.ai il microfono è bloccato: non ho registrato niente. Segui i 3 passi qui sopra col registratore del telefono.' : 'Microfono non disponibile: controlla il permesso del browser, oppure carica una registrazione.');
      $('recLive').classList.add('hide'); $('recSteps').classList.remove('hide'); logProblema('microfono negato'); return;
    }
    const ctx = Audio.get();
    if ($('countIn').checked) {
      const bpm = +$('bpm').value, spq = 60 / bpm, sr = 44100, out = new Float32Array(Math.ceil(spq * 4 * sr) + 2000);
      for (let i = 0; i < 4; i++) C.click(out, sr, i * spq, i === 0);
      Audio.play(out, sr); $('recTime').textContent = 'pronti…'; await wait(spq * 4 * 1000 - 60);
    }
    const an = ctx.createAnalyser(); an.fftSize = 1024; const srcN = ctx.createMediaStreamSource(stream); srcN.connect(an);
    const buf = new Float32Array(an.fftSize);
    const chunks = []; const mr = new MediaRecorder(stream); this.rec = mr;
    mr.ondataavailable = e => e.data.size && chunks.push(e.data);
    const t0 = Date.now();
    $('recCard').classList.add('recording'); $('recBtn').innerHTML = '<span class="dot"></span> Stop';
    const meter = () => { if (this.rec !== mr) return; an.getFloatTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v)); $('lvl').style.width = Math.min(100, p * 140) + '%'; const s = Math.round((Date.now() - t0) / 1000); $('recTime').textContent = `${Math.floor(s / 60)}:${pad(s % 60)}`; this.active(); requestAnimationFrame(meter); };
    meter();
    mr.onstop = async () => {
      stream.getTracks().forEach(t => t.stop()); srcN.disconnect(); this.rec = null;
      $('recCard').classList.remove('recording'); $('recBtn').innerHTML = '<span class="dot"></span> Registra'; $('lvl').style.width = '0';
      const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
      this.analyzeBlob(blob);
    };
    mr.start(250);
  },
  async analyzeBlob(blob) {
    if (!this.score) return;
    this.recBlob = blob; this.active();
    const prog = $('anProg'); prog.classList.remove('hide'); const bar = prog.firstElementChild; bar.style.width = '10%';
    $('recHint').textContent = 'Ascolto la registrazione…'; avvisoOff();
    const nome = blob.name || 'registrazione', kb = Math.round((blob.size || 0) / 1024);
    try {
      if (!blob.size) throw new Error('il file è vuoto (0 KB)');
      const ctx = Audio.get();
      let ab;
      try { ab = await ctx.decodeAudioData(await blob.arrayBuffer()); }
      catch { throw new Error(`non riesco a leggere "${nome}" (${kb} KB, tipo ${blob.type || 'sconosciuto'}). Prova a salvare la registrazione in m4a, mp3 o wav`); }
      avviso(`Ricevuto "${nome}": ${Math.round(ab.duration)} secondi. Analizzo…`, true);
      if (ab.duration > 420) throw new Error('Registrazione troppo lunga: massimo 7 minuti. Scegli un tratto di battute.');
      const mono = new Float32Array(ab.length);
      for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / ab.numberOfChannels; }
      let peak = 0; for (let i = 0; i < mono.length; i += 7) peak = Math.max(peak, Math.abs(mono[i]));
      if (ab.duration < 2) throw new Error(`la registrazione dura solo ${ab.duration.toFixed(1)} secondi`);
      if (peak < 0.003) throw new Error('la registrazione è muta: il microfono non ha preso il suono');
      bar.style.width = '35%';
      const opts = { repeats: $('ritornelli').checked, range: this.range(), bpm: null };
      const res = await runAnalysis(this.score, mono, ab.sampleRate, opts, p => bar.style.width = p + '%');
      bar.style.width = '100%';
      this.result = res; this.result.secondi = Math.round(ab.duration);
      if (this.osmd) this.colorOsmd(); else this.drawTab();
      this.showResult(res, true);
      await this.saveResult(res);
      $('recHint').textContent = '';
      avviso(`Fatto: ${pct(res.summary.acc)} di note giuste. Risultati qui sotto.`, true);
      $('risultati').scrollIntoView({ behavior: 'smooth' });
    } catch (err) { $('recHint').textContent = ''; avviso('Non ho potuto analizzare: ' + (err.message || err)); logProblema('analisi', `${nome} ${kb}KB ${blob.type}: ${err.message || err}`); }
    setTimeout(() => prog.classList.add('hide'), 600);
  },
  showResult(res, fresh) {
    const s = res.summary, target = this.item.bpmObiettivo;
    $('risultati').classList.remove('hide');
    $('rTitolo').textContent = fresh ? 'Com\'è andata' : 'L\'ultima prova';
    $('rKpi').innerHTML = [
      [pct(s.acc), `note giuste (${s.ok} su ${s.total})`],
      [pct(s.rhythm), 'note a tempo'],
      [s.bpm ? s.bpm + ' bpm' : '–', target ? `velocità (obiettivo ${target})` : 'velocità'],
      [pct(s.steadiness), 'regolarità del tempo']
    ].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
    const ms = res.measures;
    $('mstrip').innerHTML = ms.map((m, i) => { const col = m.acc >= .9 && !m.rhythmOff ? COLORS.ok : m.acc >= .7 ? COLORS.debole : COLORS.sbagliata; const num = this.score.measures[m.measure].number; return `<button style="background:${col}" data-m="${m.measure}" title="battuta ${esc(num)}: ${pct(m.acc)}">${esc(num)}</button>`; }).join('');
    $('mstrip').querySelectorAll('button').forEach(b => b.onclick = () => { const m = +b.dataset.m; $('da').value = m + 1; $('a').value = Math.min(this.score.measures.length, m + 2); $('bpm').value = Math.max(30, Math.round((s.bpm || +$('bpm').value) * 0.8)); $('bpmLab').textContent = $('bpm').value; toast(`Battute ${m + 1}–${Math.min(this.score.measures.length, m + 2)} a ${$('bpm').value} bpm: ascolta e poi registra.`); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    const cb = [];
    if (this.posiz) { const acc = {}; for (const m of ms) if (m.notes) acc[m.measure] = Math.min(acc[m.measure] ?? 1, m.acc);
      for (let i = 0; i + 1 < this.posiz.length; i++) { const a = this.posiz[i], b = this.posiz[i + 1]; if (acc[i + 1] == null || acc[i + 1] >= 0.85 || !a.nome || !b.nome || radice(a) === radice(b)) continue; cb.push(`Cambio ${a.nome} → ${b.nome} (battute ${this.score.measures[i].number}→${this.score.measures[i + 1].number}): ${pct(acc[i + 1])} di note giuste nella battuta d'arrivo.`); }
    }
    $('issues').innerHTML = [...cb.slice(0, 3), ...issues(res, this.score)].map(t => `<li>${esc(t)}</li>`).join('') || '<li>Nessun errore trovato: alza la velocità di 4 bpm.</li>';
    $('drillBtn').classList.toggle('hide', inClaude() || !ms.some(m => m.notes && (m.acc < 0.9 || m.rhythmOff)));
    $('ascoltaMe').classList.toggle('hide', !this.recBlob); $('consiglio').classList.toggle('hide', !inClaude());
  },
  showStored(r) { this.result = r; if (this.osmd) this.colorOsmd(); else this.drawTab(); this.showResult(r, false); },
  async saveResult(res) {
    const today = dayStr(), s = res.summary, it = this.item;
    const per = {}; for (const m of res.measures) per[m.measure] = Math.min(per[m.measure] == null ? 1 : per[m.measure], m.acc);
    const old = brano(this.id) || {};
    const battute = { ...(this.range() ? old.battute || {} : {}), ...per };
    const reached = s.acc >= .9 && s.bpm && s.bpm >= (it.bpmObiettivo || 0) * 0.9 && !this.range();
    let intervallo = old.intervallo || 1;
    intervallo = reached ? Math.min(21, intervallo * 2) : s.acc < .75 ? 1 : intervallo;
    const doc = { ...old, titolo: it.titolo, autore: it.autore || '', categoria: old.categoria || (this.id.startsWith('es-') ? 'esercizio' : 'repertorio'), stato: old.stato === 'da iniziare' || !old.stato ? 'in studio' : old.stato,
      bpmObiettivo: it.bpmObiettivo, ultima: today, acc: +s.acc.toFixed(3), bpm: s.bpm || +$('bpm').value, battute, intervallo, prossimo: addDays(today, intervallo), riusciteDiFila: reached ? (old.riusciteDiFila || 0) + 1 : 0,
      ultimoRisultato: { summary: s, measures: res.measures, notes: res.notes.filter(n => n.status !== 'ok' || n.rhythm).map(n => ({ ref: n.ref, k: n.k, measure: n.measure, midi: n.midi, status: n.status, wrong: n.wrong, rhythm: n.rhythm || null, dev: n.dev })) } };
    delete doc.id; delete doc.statoManuale;
    if (JSON.stringify(doc).length > 200000) doc.ultimoRisultato.notes = doc.ultimoRisultato.notes.slice(0, 300);
    await Store.set('brani/' + this.id, doc);
    const i = S.brani.findIndex(b => b.id === this.id); if (i >= 0) S.brani[i] = { id: this.id, ...doc }; else S.brani.push({ id: this.id, ...doc });
    this.item = { ...this.item, ...doc };
    const mk = monthKey(today), month = await Store.get('sessioni/' + mk) || { voci: [], minuti: {} };
    const r = this.range();
    month.voci.push({ quando: new Date().toISOString().slice(0, 19), giorno: today, brano: this.id, titolo: it.titolo, battute: r ? `${r[0] + 1}-${r[1] + 1}` : 'tutto', acc: +s.acc.toFixed(3), ritmo: s.rhythm == null ? null : +s.rhythm.toFixed(3), bpm: s.bpm, regolarita: s.steadiness == null ? null : +s.steadiness.toFixed(3), secondi: res.secondi || s.seconds, deboli: res.measures.filter(m => m.acc < .8).map(m => m.measure + 1).slice(0, 12) });
    month.voci = month.voci.map(v => ({ ...v, quando: v.quando.length > 16 ? v.quando : v.quando }));
    month.voci[month.voci.length - 1].quando = localStamp();
    await Store.set('sessioni/' + mk, month); S.sess[mk] = month;
    if (reached && (doc.riusciteDiFila || 0) >= 2 && doc.categoria === 'metodo') toast('Due prove pulite a velocità: puoi segnarlo come imparato in "Modifica".', 6000);
    try { await Lezione.risultato(res); } catch (e) { console.warn('lezione', e.message); }
  },
  /* ----- tempo di studio ----- */
  active() { this.lastActive = Date.now(); },
  tick() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible' && (this.playing || this.rec || Date.now() - this.lastActive < 120000)) this.practiceSec += 5;
      if (this.practiceSec - this.practiceSaved >= 120) this.savePractice();
    }, 5000);
  },
  async savePractice() {
    const add = this.practiceSec - this.practiceSaved; if (add < 30) return;
    this.practiceSaved = this.practiceSec;
    const today = dayStr(), mk = monthKey(today);
    try { const m = (await Store.get('sessioni/' + mk)) || { voci: [], minuti: {} }; m.minuti = m.minuti || {}; m.minuti[today] = +(((m.minuti[today] || 0) + add / 60).toFixed(1)); await Store.set('sessioni/' + mk, m); S.sess[mk] = m; } catch {}
  }
};
function avviso(msg, ok) { const a = $('avviso'); a.textContent = msg; a.className = 'avviso' + (ok ? ' ok' : ''); if (!ok) a.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
function avvisoOff() { $('avviso').className = 'avviso hide'; }
async function logProblema(cosa, dettagli) {
  try { const mk = monthKey(), m = (await Store.get('sessioni/' + mk)) || { voci: [], minuti: {} }; m.problemi = (m.problemi || []).slice(-19); m.problemi.push({ quando: localStamp(), brano: Studio.id, cosa, dettagli: String(dettagli || '').slice(0, 300), ua: navigator.userAgent.slice(0, 120) }); await Store.set('sessioni/' + mk, m); S.sess[mk] = m; } catch {}
}
function localStamp() { const d = new Date(); return `${dayStr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function inClaude() { return !!(window.claude && window.claude.use); }

/* ---------------- Dal vivo: ascolta e colora mentre suoni ---------------- */
/* sensibilità del dal vivo: lev = dB sopra il rumore per un attacco, snr = dB della nota attesa sul rumore, rise = dB di crescita nella sua banda */
const med = a => { const t = a.slice().sort((x, y) => x - y); return t[Math.floor(t.length / 2)]; };
const lin = db => { const o = new Float32Array(db.length); for (let i = 0; i < db.length; i++) o[i] = Math.pow(10, Math.max(-140, db[i]) / 20); return o; };
const SENS = { bassa: { lev: 18, snr: 22, rise: 5 }, media: { lev: 13, snr: 16, rise: 3 }, alta: { lev: 9, snr: 11, rise: 2 } };
try { const v = localStorage.getItem('corde-sens'); if (v && SENS[v]) $('liveSens').value = v; } catch {}
/* taratura: profilo della chitarra di Danilo col suo telefono (corde a vuoto) */
const OPEN = { 6: 40, 5: 45, 4: 50, 3: 55, 2: 59, 1: 64 };
const SENS_OFF = { bassa: 5, media: 0, alta: -5 };
const Tara = {
  get() { try { return JSON.parse(localStorage.getItem('corde-tara') || 'null'); } catch { return null; } },
  set(v) { try { localStorage.setItem('corde-tara', JSON.stringify(v)); } catch {} },
  // corda più probabile per una nota senza diteggiatura: la più acuta che la contiene entro il V tasto
  stringOf(n) { if (n.string >= 1 && n.string <= 6) return n.string; for (let st = 1; st <= 6; st++) if (n.midi >= OPEN[st] && n.midi - OPEN[st] <= 5) return st; return n.midi < 45 ? 6 : 1; },
  // soglie per una nota: dB della banda sul rumore richiesti, armoniche da guardare
  forNote(n, sensName) {
    const t = this.get(), base = SENS[sensName] || SENS.media;
    if (!t) return { snr: base.snr, harm: [1, 2, 3, 4] };
    const c = t.corde[this.stringOf(n)]; if (!c) return { snr: base.snr, harm: [1, 2, 3, 4] };
    const best = Math.max(...c.snrH);
    const harm = c.snrH.map((v, i) => [v, i + 1]).filter(([v]) => v >= Math.min(12, best - 6)).map(([, h]) => h);
    return { snr: Math.max(8, Math.min(26, best - 22 + SENS_OFF[sensName])), harm: harm.length ? harm : [1, 2, 3] };
  },
  onsetLev(sensName) {
    const t = this.get(); if (!t) return (SENS[sensName] || SENS.media).lev;
    const lows = Object.values(t.corde).map(c => c.lev); return Math.max(6, Math.min(22, Math.min(...lows) - 14 + SENS_OFF[sensName]));
  }
};
const Live = {
  on: false,
  collega(stream, nuovo) {
    const ctx = Audio.nuovo(), sr = ctx.sampleRate, src = ctx.createMediaStreamSource(stream);
    const anS = ctx.createAnalyser(); anS.fftSize = 1024; anS.smoothingTimeConstant = 0;
    const anL = ctx.createAnalyser(); anL.fftSize = nuovo ? CREATURA.geni.finestra : 8192; anL.smoothingTimeConstant = 0;
    src.connect(anS); src.connect(anL);
    // la creatura 7 ascolta il suono grezzo (gli ultimi 0,7 s), non gli spettri del telefono
    this.or7 = null; if (nuovo && CREATURA.orecchio) { const an = ctx.createAnalyser(); an.fftSize = 32768; src.connect(an); const t = Tara.get(), c = t ? Object.values(t.corde).map(x => x.cents).filter(x => x != null) : [];
      this.or7 = { an, buf: new Float32Array(32768), o: new Orecchio7(sr, c.length ? Math.max(-45, Math.min(45, 5 * Math.round(med(c) / 5))) : 0) }; }
    return { ctx, sr, src, anS, anL };
  },
  registra() { this.recChunks = []; const ch = this.recChunks; try { this.rec = new MediaRecorder(this.stream); this.rec.ondataavailable = e => e.data.size && ch.push(e.data); this.rec.start(1000); } catch { this.rec = null; } },
  /* l'audio non parte (orologio fermo o microfono muto) mentre misuro la stanza: rifaccio tutto da capo, al massimo 3 volte */
  async riparti(perche) {
    if (this.riparto) return; this.riparto = true; const giro = this.giro; this.tentativi++;
    try {
      if (this.tentativi > 3) { this.guasto = true; const m = perche === 'fermo' ? 'L\'audio del telefono non parte.' : 'Il microfono non manda suono.'; this.show(m + ' Il telefono è collegato in Bluetooth all\'auto o alle cuffie? Scollegalo e riprova. Se no, chiudi le altre app che usano il microfono.'); avviso(m + ' Il telefono è collegato in Bluetooth all\'auto o alle cuffie? Scollegalo e riprova. Se no, chiudi le altre app che usano il microfono.'); logProblema('dal vivo non parte: ' + perche, Audio.ctx && Audio.ctx.state); return; }
      this.show('L\'audio non parte, riprovo (' + this.tentativi + ' di 3)…');
      let stream = this.stream;
      if (perche === 'muto') { try { this.rec && this.rec.state !== 'inactive' && this.rec.stop(); } catch {} stream.getTracks().forEach(t => t.stop()); stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
      if (!this.on || giro !== this.giro) { if (stream !== this.stream) stream.getTracks().forEach(t => t.stop()); return; }
      try { this.src.disconnect(); } catch {}
      if (stream === this.stream) { try { this.rec && this.rec.state !== 'inactive' && this.rec.stop(); } catch {} }
      this.stream = stream; const { ctx, sr, src, anS, anL } = this.collega(stream, this.nuovo);
      Object.assign(this, { sr, src, anS, anL, fS: new Float32Array(anS.frequencyBinCount), fL: new Float32Array(anL.frequencyBinCount), prevS: null, flux: [], ring: [], levHist: [], cal: [], calUntil: ctx.currentTime + 1.2, tStart: ctx.currentTime, zeroDa: null, orol: null, log: [] });
      this.registra();
    } catch (e) { this.guasto = true; this.show('Il microfono non risponde: chiudi e riapri Corde.'); logProblema('dal vivo: ripartenza fallita', e && e.message); }
    finally { this.riparto = false; }
  },
  async start() {
    const st = Studio; if (!st.score || this.on) return;
    Nota.chiudi(); st.stopAll(); st.active(); avvisoOff();
    const nuovo = $('liveNuovo').checked && !this.wantTara && $('liveMode').value === 'aspetta';
    if (nuovo) scegliCreatura($('liveCreatura').value);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch { avviso(inClaude() ? 'Qui dentro claude.ai il microfono è bloccato: apri Corde dal browser (catsassistant.github.io/corde).' : 'Microfono non disponibile: controlla il permesso del browser.'); logProblema('microfono negato (dal vivo)'); return; }
    const { ctx, sr, src, anS, anL } = this.collega(stream, nuovo);
    const tara = this.wantTara; this.wantTara = false;
    const played = tara ? { notes: [6, 5, 4, 3, 2, 1].map((c, i) => ({ midi: OPEN[c], string: c, fret: 0, startQ: i, measure: -1, inMeasureQ: i, durQ: 1 })) } : C.expand(st.score, $('ritornelli').checked, st.range());
    // spartito col capotasto suonato senza: stesse forme, tutto piu' basso di tanti semitoni quanti sono i tasti del capo
    this.giu = !tara && st.capo > 0 && $('liveSenzaCapo').checked ? st.capo : 0;
    if (this.giu) played.notes = played.notes.map(n => ({ ...n, midi: n.midi - this.giu }));
    const groups = [];
    played.notes.forEach(n => { const g = groups[groups.length - 1]; if (g && Math.abs(g.q - n.startQ) < 1e-6) g.notes.push(n); else groups.push({ i: groups.length, q: n.startQ, notes: [n], tries: 0, done: false }); });
    // pulisci i colori di prima
    st.result = null; if (st.osmd) { st.colorOsmd(false); st.osmd.render(); } else st.drawTab();
    const els = st.noteEls();
    let stops = null; if (st.osmd && !tara) { try { stops = st.cursorStops(played); st.osmd.cursor.show(); } catch { stops = null; } }
    Object.assign(this, { on: true, stream, src, anS, anL, sr, played, groups, els, stops, pos: 0, cpos: 0, mode: tara ? 'tara' : $('liveMode').value, taraRes: {}, bpm: +$('bpm').value,
      fS: new Float32Array(anS.frequencyBinCount), fL: new Float32Array(anL.frequencyBinCount), prevS: null, flux: [], ring: [], pending: [], conf: null, lastOn: 0, results: [], t0: 0,
      nuovo, sensName: tara || nuovo ? 'alta' : $('liveSens').value, sens: { ...(SENS[tara || nuovo ? 'alta' : $('liveSens').value] || SENS.media), lev: tara ? SENS.alta.lev : Tara.onsetLev(nuovo ? 'alta' : $('liveSens').value) }, cal: [], calUntil: ctx.currentTime + 1.2, nfS: null, nfL: null, nfLev: -100, levHist: [] });
    try { localStorage.setItem('corde-sens', $('liveSens').value); } catch {}
    // registro anche l'audio della prova, per la diagnosi (si scarica alla fine se serve)
    this.log = []; this.tStart = ctx.currentTime; this.diag = null; this.registra();
    this.giro = (this.giro || 0) + 1; this.tentativi = 0; this.riparto = false; this.guasto = false; this.orol = null; this.zeroAvviso = false; this.fermoAvviso = false;
    $('livePanel').classList.remove('hide'); $('liveBtn').textContent = 'In ascolto…'; $('liveBtn').disabled = true;
    $('liveSkip').classList.toggle('hide', this.mode === 'tempo');
    $('livePanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    this.cursorTo(0);
    if (this.mode === 'tempo') {
      const spq = 60 / this.bpm, out = new Float32Array(Math.ceil(spq * 4 * 44100) + 2000);
      for (let i = 0; i < 4; i++) C.click(out, 44100, i * spq, i === 0);
      this.countIn = out; this.spq = spq;
    }
    this.show('Silenzio un attimo: ascolto la stanza…');
    this.zeroDa = null; this.tun = []; this.tunS = {}; this.tunMed = 0; this.ev = []; this.evConf = null; this.cand = null; this.miss = 0; this.taraC = Tara.get(); if (this.nuovo) this.segInit(); this.wakeOn();
    this.timer = setInterval(() => this.tick(), 10);
  },
  stop(silent) {
    if (!this.on) return;
    this.on = false; clearInterval(this.timer);
    try { this.wake && this.wake.release(); } catch {} this.wake = null;
    try { if (this.rec && this.rec.state !== 'inactive') { const chunks = this.recChunks, info = { quando: new Date().toISOString(), brano: Studio.item && Studio.item.titolo, modo: this.mode, ascolto: this.nuovo ? CREATURA.nome : 'classico', senzaCapo: this.giu || 0, sens: this.sensName, calcoloMs: +(this.calc || 0).toFixed(2), rumore: Math.round(this.nfLev), taratura: Tara.get(), pos: this.pos, note: this.groups.length, attacchi: this.log };
      this.rec.onstop = () => { this.diag = { blob: new Blob(chunks, { type: this.rec.mimeType || 'audio/webm' }), info }; $('diagBtn').classList.remove('hide'); Prove.salva(this.diag); if (!silent && !Drill.on) Nota.offri(this.diag); }; this.rec.stop(); } } catch {}
    try { this.stream.getTracks().forEach(t => t.stop()); this.src.disconnect(); } catch {}
    $('liveBtn').textContent = 'Suona, ti ascolto'; $('liveBtn').disabled = false; $('livePanel').classList.add('hide');
    try { Studio.osmd && Studio.osmd.cursor.hide(); } catch {}
    if (this.mode === 'tara') { if (!silent) this.taraFine(); return; }
    if (!silent && this.results.length) this.finish();
    else if (!silent || silent === 'utente') Drill.stopAll();
  },
  /* schermo sempre acceso mentre ascolto: se si spegne, Android toglie il microfono alla pagina */
  async wakeOn() { try { if (navigator.wakeLock && this.on) this.wake = await navigator.wakeLock.request('screen'); } catch { this.wake = null; } },
  cursorTo(gi) {
    const st = Studio; if (!st.osmd || !this.stops) return;
    const q = this.groups[gi] ? this.groups[gi].q : Infinity;
    try { while (this.cpos + 1 < this.stops.length && (this.stops[this.cpos] == null || this.stops[this.cpos] < q - 1e-6)) { st.osmd.cursor.next(); this.cpos++; } } catch {}
  },
  keyOf(g) { const n = g.notes[0]; return n.measure + '|' + Math.round(n.inMeasureQ * 96); },
  mark(g, status, extra) {
    g.done = true; g.status = status; g.tAcc = +(Audio.ctx.currentTime - this.tStart).toFixed(2); if (status === 'ok') this.ev = [];
    const col = status === 'ok' ? COLORS.ok : status === 'tardi' ? COLORS.late : status === 'fatica' ? COLORS.debole : COLORS.sbagliata;
    if (this.mode === 'tara') return;
    Studio.paint(this.els[this.keyOf(g)], col);
    for (const n of g.notes) this.results.push({ ref: n.ref, id: n.id, k: n.k, measure: n.measure, midi: n.midi, startQ: n.startQ, status: status === 'ok' || status === 'tardi' ? 'ok' : status === 'fatica' ? 'debole' : status === 'sbagliata' ? 'sbagliata' : 'manca', rhythm: status === 'tardi' ? (extra && extra.dev < 0 ? 'in anticipo' : 'in ritardo') : null, dev: extra ? extra.dev : null, wrong: extra ? extra.wrong : null });
  },
  flash(g) { const els = this.els[this.keyOf(g)]; Studio.paint(els, COLORS.sbagliata); setTimeout(() => { if (!g.done) Studio.paint(els, null); }, 350); },
  // la posizione della mano sinistra: quella della battuta in corso e, piccola, la prossima diversa
  showPos(g) {
    const P = Studio.posiz, box = $('livePos'); if (!box) return;
    if (!P || !g || this.mode === 'tara' || g.notes[0].measure < 0) { box.innerHTML = ''; return; }
    const cur = P[g.notes[0].measure]; if (!cur) { box.innerHTML = ''; return; }
    let nx = null; for (let k = this.pos + 1; k < this.groups.length; k++) { const q = P[this.groups[k].notes[0].measure]; if (q && q.chiave !== cur.chiave) { nx = q; break; } }
    posHtml(box, cur, nx);
  },
  show(msg) {
    const g = this.groups[this.pos];
    if (!msg && g && this.mode === 'tara') msg = `Suona la ${g.notes[0].string}ª corda a vuoto (${C.noteName(g.notes[0].midi).replace(/\d+$/, '')})`;
    $('liveNext').textContent = msg || (g ? g.notes.map(n => `${C.noteName(n.midi).replace(/\d+$/, '')} (${n.string ? n.string + 'ª ' + (n.fret === 0 ? 'vuota' : 'tasto ' + n.fret) : ''})`).join(' + ') : 'Finito!');
    this.showPos(g);
    const ok = this.groups.filter(x => x.done && (x.status === 'ok' || x.status === 'tardi')).length;
    $('liveCount').textContent = `${this.pos}/${this.groups.length} · ${ok} giuste`;
  },
  /* frequenza attesa di una nota SULLA TUA chitarra: La 440 corretto con l'accordatura (taratura per corda, o imparata mentre suoni) */
  // base: la corda a vuoto dalla taratura (se c'è); in più lo scarto che imparo dalle note che suoni (mediana)
  baseC(m) { const t = this.taraC, c = t && t.corde[Tara.stringOf({ midi: m })]; return c && c.cents != null ? c.cents : 0; },
  offC(m) {
    if (this.mode === 'tara') return 0;
    const st = Tara.stringOf({ midi: m }), l = (this.tunS || {})[st];
    return this.baseC(m) + (l && l.length >= 3 ? med(l) : this.tunMed || 0);
  },
  fq(m) { return 440 * Math.pow(2, (m - 69) / 12 + this.offC(m) / 1200); },
  harm(spec, midi, binHz) {
    let s = 0;
    for (let h = 1; h <= 5; h++) { const b = this.fq(midi) * h / binHz; if (b >= spec.length - 2) break; const k = Math.round(b); s += Math.max(spec[k - 1] || 0, spec[k], spec[k + 1] || 0) * Math.pow(0.8, h - 1); }
    return s;
  },
  /* giudica un attacco: quali note sento? */
  /* quanto la nota m sporge dal rumore di fondo (dB) e quanto è cresciuta rispetto a prima dell'attacco */
  band(pre, post, m, harm) {
    const binHz = this.sr / this.anL.fftSize; let snr = -99, rise = -99;
    for (const h of harm || [1, 2, 3, 4]) {
      const b = Math.round(this.fq(m) * h / binHz); if (b >= post.length - 2) break;
      let a = 0, k0 = b; for (let k = b - 1; k <= b + 1; k++) if (post[k] > a) { a = post[k]; k0 = k; }
      const s = 20 * Math.log10(a / (this.nfL[k0] || 1e-7));
      const r = 20 * Math.log10(a / (Math.max(pre[k0 - 1], pre[k0], pre[k0 + 1]) || 1e-7));
      if (s > snr) { snr = s; rise = r; }
    }
    return { snr, rise };
  },
  /* è davvero una nota? Le armoniche della nota m devono essere picchi stretti, molto sopra lo spettro
     che sta FRA le armoniche (un battito di mani, un colpo o un fruscio alzano tutto allo stesso modo).
     exp = tutte le note attese, per non contare le loro armoniche come "fra". */
  tonal(post, m, exp, need, pre) {
    const binHz = this.sr / this.anL.fftSize, hi = Math.min(4500, this.sr / 2 - 100), lo = 70;
    const d = k => 20 * Math.log10((post[k] || 1e-9) / (this.nfL[k] || 1e-7));
    const kLo = Math.ceil(lo / binHz), kHi = Math.floor(hi / binHz);
    const near = new Uint8Array(kHi + 2);
    for (const e of exp) { const f = this.fq(e); for (let h = 1; f * h < hi; h++) { const c = f * h / binHz, w = Math.max(2, Math.ceil(c * 0.03)); for (let k = Math.max(0, Math.floor(c - w)); k <= Math.min(kHi, Math.ceil(c + w)); k++) near[k] = 1; } }
    const fra = []; for (let k = kLo; k <= kHi; k++) if (!near[k]) fra.push(d(k));
    fra.sort((a, b) => a - b); const B = fra.length ? fra[Math.floor(fra.length * 0.75)] : 0; // il 75° percentile fra le armoniche
    // quanto è cresciuto lo spettro fra le armoniche (un colpo alza tutto: la nota deve crescere di più)
    let rB = 0; if (pre) { const r = []; for (let k = kLo; k <= kHi; k += 2) if (!near[k]) r.push(20 * Math.log10((post[k] || 1e-9) / (pre[k] || 1e-9))); r.sort((a, b) => a - b); rB = r.length ? r[Math.floor(r.length / 2)] : 0; }
    const f0 = this.fq(m); let cnt = 0, best = -99, lowOk = false;
    for (let h = 1; h <= 8 && f0 * h < hi; h++) {
      const c = f0 * h / binHz, w = Math.max(1, Math.round(c * 0.02)); let k0 = Math.round(c), a = 0;
      for (let k = Math.round(c) - w; k <= Math.round(c) + w; k++) if (post[k] > a) { a = post[k]; k0 = k; }
      // picco locale: più alto dei vicini a ±3 bin
      const loc = a > (post[k0 - 3] || 0) * 1.6 && a > (post[k0 + 3] || 0) * 1.6;
      const ct = d(k0) - B;
      if (loc && ct >= need) { cnt++; if (h <= 3) lowOk = true; }
      best = Math.max(best, ct);
    }
    return { cnt, contrast: Math.round(best), ok: cnt >= 2 && lowOk, rB: Math.round(rB) };
  },
  /* scomposizione dell'energia NUOVA (dopo − prima) in "pettini" di armoniche delle note candidate (NNLS, aggiornamenti moltiplicativi).
     Le note che risuonano già non crescono e spariscono da sole; voce e rumori si spiegano male con i pettini. Calcolata una volta per attacco. */
  scomponi(pre, post) {
    if (this._sc && this._sc.post === post && this._sc.pos === this.pos) return this._sc;
    const binHz = this.sr / this.anL.fftSize, kLo = Math.ceil(60 / binHz), kHi = Math.floor(3000 / binHz), K = kHi - kLo + 1;
    const x = new Float64Array(K); let xx = 0;
    for (let k = 0; k < K; k++) { const v = Math.max(0, post[k + kLo] - pre[k + kLo]); x[k] = v; xx += v * v; }
    const cands = [];
    for (let i = Math.max(0, this.pos - 3); i <= Math.min(this.groups.length - 1, this.pos + 10); i++) for (const n of this.groups[i].notes) for (const d of [0, -1, 1, -2, 2]) { const z = n.midi + d; if (z >= 38 && z <= 90 && !cands.includes(z)) cands.push(z); }
    const T = cands.map(m => {
      const f0 = this.fq(m), t = new Float64Array(K); let nn = 0;
      for (let h = 1; h <= 16 && f0 * h < 3000; h++) {
        const c = f0 * h / binHz - kLo, sg = 1.3 + c * 0.003, w = Math.pow(h, -0.6);
        for (let k = Math.max(0, Math.floor(c - 3 * sg)); k <= Math.min(K - 1, Math.ceil(c + 3 * sg)); k++) t[k] += w * Math.exp(-0.5 * ((k - c) / sg) ** 2);
      }
      for (let k = 0; k < K; k++) nn += t[k] * t[k]; nn = Math.sqrt(nn) || 1; for (let k = 0; k < K; k++) t[k] /= nn; return t;
    });
    const C = cands.length, a = new Float64Array(C).fill(Math.sqrt(xx / C) || 1e-9), Tx = new Float64Array(C), G = [];
    for (let i = 0; i < C; i++) { let s = 0; for (let k = 0; k < K; k++) s += T[i][k] * x[k]; Tx[i] = Math.max(0, s); }
    for (let i = 0; i < C; i++) { G[i] = new Float64Array(C); for (let j = 0; j <= i; j++) { let s = 0; const ti = T[i], tj = T[j]; for (let k = 0; k < K; k++) s += ti[k] * tj[k]; G[i][j] = s; G[j] && (G[j][i] = s); } }
    for (let i = 0; i < C; i++) for (let j = i + 1; j < C; j++) G[i][j] = G[j][i];
    for (let it = 0; it < 80; it++) for (let i = 0; i < C; i++) { let d = 0; for (let j = 0; j < C; j++) d += G[i][j] * a[j]; a[i] *= Tx[i] / (d + 1e-12); }
    let rr = 0; for (let k = 0; k < K; k++) { let y = 0; for (let i = 0; i < C; i++) y += a[i] * T[i][k]; rr += (x[k] - y) ** 2; }
    const share = {}; for (let i = 0; i < C; i++) share[cands[i]] = a[i] * a[i] / (xx || 1e-12);
    this._sc = { post, pos: this.pos, share, fit: 1 - rr / (xx || 1e-12), energia: 10 * Math.log10(xx + 1e-20) };
    return this._sc;
  },
  judge(pre, post, g, mid) {
    const binHz = this.sr / this.anL.fftSize, sens = this.sens;
    const flux = post.map((v, i) => Math.max(0, v - pre[i] * 0.9));
    const S = {}, F = {}, P = {}; let mS = 0, mF = 0, mP = 0;
    for (let m = 40; m <= 88; m++) { S[m] = this.harm(post, m, binHz); F[m] = this.harm(flux, m, binHz); P[m] = this.harm(pre, m, binHz); mS = Math.max(mS, S[m]); mF = Math.max(mF, F[m]); mP = Math.max(mP, P[m]); }
    const exp = g.notes.map(n => n.midi), pg = this.groups[g.i - 1];
    // note che probabilmente risuonano ancora (le ultime 6 e le prossime 2): le loro armoniche non sono "rumore"
    const ctx = exp.slice(); for (let i = Math.max(0, (g.i || 0) - 6); i <= Math.min(this.groups.length - 1, (g.i || 0) + 2); i++) for (const n of this.groups[i].notes) if (!ctx.includes(n.midi)) ctx.push(n.midi);
    let present = 0, wrong = null, wrongV = 0;
    for (const nn of g.notes) {
      const m = nn.midi, th = this.mode === 'tara' ? { snr: SENS.alta.snr, harm: [1, 2, 3, 4] } : Tara.forNote(nn, this.sensName);
      const ringing = P[m] / (mP || 1) > 0.3 && mP > mS * 0.15;
      const p = ringing ? F[m] / (mF || 1) : Math.max(0.8 * S[m] / (mS || 1), F[m] / (mF || 1));
      const bd = this.band(pre, post, m, th.harm);
      // la decisione: quanta parte dell'energia nuova spiega questa nota (scomposizione in pettini di armoniche)
      const sc = this.scomponi(pre, post), sh = sc.share[m] || 0, mx = Math.max(...Object.values(sc.share));
      const shNeed = this.mode === 'tara' ? 0.1 : { bassa: 0.18, media: 0.12, alta: 0.08 }[this.sensName] || 0.12;
      const nm = { ok: sh >= shNeed && sh >= 0.45 * mx && sc.fit >= 0.3, sh: +sh.toFixed(2), fit: +sc.fit.toFixed(2), top: Object.entries(sc.share).sort((u, v) => v[1] - u[1]).slice(0, 3).map(([z, v]) => z + ':' + v.toFixed(2)).join(' ') };
      const tu = nm.ok ? this.tunOk(nn, post) : { ok: false, cents: null };
      const tn = { ok: nm.ok, cnt: Math.round(sh * 100), contrast: Math.round(sc.fit * 100) };
      this.lastBand = { m, ...bd, need: th.snr, ton: tn, tun: tu, nmf: nm };
      if (bd.snr >= th.snr && nm.ok && tu.ok) present++;
      // nota sbagliata: un semitono o due accanto spiega molta più energia della nota attesa
      for (const d of [-2, -1, 1, 2]) { const z = m + d; if (exp.includes(z)) continue; const v = sc.share[z] || 0; if (v > wrongV && v >= 0.3 && v >= 2 * sh && v >= 0.8 * mx && sc.fit >= 0.4) { wrongV = v; wrong = z; } }
    }
    const need = exp.length === 1 ? 1 : Math.ceil(exp.length / 2);
    return { ok: present >= need, wrong };
  },
  /* intonazione: di quanti cents l'armonica più forte (fra la 1ª e la 4ª, sopra 150 Hz) sta dalla nota attesa.
     Una corda pizzicata è intonata e ferma; una voce scivola e quasi mai cade giusta sulla nota. */
  pitch(spec, m, h0) {
    const binHz = this.sr / this.anL.fftSize, f0 = this.fq(m), L = k => 20 * Math.log10((spec[k] || 1e-9));
    let best = null;
    for (let h = 1; h <= 4; h++) {
      if (h0 && h !== h0) continue; if (!h0 && f0 * h < 150 && h < 4) continue;
      const c = f0 * h / binHz, w = Math.max(2, Math.round(c * 0.035)); let k0 = -1, a = 0;
      for (let k = Math.round(c) - w; k <= Math.round(c) + w; k++) if (spec[k] > a && spec[k] >= spec[k - 1] && spec[k] >= spec[k + 1]) { a = spec[k]; k0 = k; }
      if (k0 < 1 || (best && a <= best.a)) continue;
      const y1 = L(k0 - 1), y2 = L(k0), y3 = L(k0 + 1), den = y1 - 2 * y2 + y3, d = den ? Math.max(-0.5, Math.min(0.5, 0.5 * (y1 - y3) / den)) : 0;
      best = { h, a, cents: 1200 * Math.log2((k0 + d) * binHz / (f0 * h)) };
    }
    return best;
  },
  // impara l'accordatura solo dalle note confermate (scarto rispetto alla taratura, per corda)
  impara(m, cents) {
    if (this.mode === 'tara' || cents == null || Math.abs(cents) > 60) return;
    const r = cents + this.offC(m) - this.baseC(m), st = Tara.stringOf({ midi: m });
    this.tun.push(r); if (this.tun.length > 25) this.tun.shift(); this.tunMed = this.tun.length >= 3 ? med(this.tun) : 0;
    const l = (this.tunS[st] = this.tunS[st] || []); l.push(r); if (l.length > 9) l.shift();
  },
  tunOk(nn, post) {
    // pitch() misura già rispetto all'accordatura stimata: qui conta solo lo scarto residuo
    const off = this.offC(nn.midi), pn = this.pitch(post, nn.midi); if (!pn) return { ok: false, cents: null };
    const learned = this.mode !== 'tara' && this.tun.length >= 3;
    const tol = (this.mode === 'tara' ? 60 : { bassa: 35, media: 40, alta: 50 }[this.sensName] || 40) + (this.mode !== 'tara' && !learned ? 15 : 0);
    const ok = Math.abs(pn.cents) <= tol;
    this.accordatura = Math.round(off);
    return { ok, cents: Math.round(pn.cents) };
  },
  /* il picco più forte fra quelli appena cresciuti deve essere un'armonica di una nota attesa:
     una voce o un'altra nota che "toccano" qualche armonica giusta hanno comunque il loro picco principale altrove.
     Le note che suonavano già (code, corde che risuonano) non crescono e non contano. */
  spiegato(pre, post, exp) {
    const binHz = this.sr / this.anL.fftSize, kLo = Math.ceil(70 / binHz), kHi = Math.min(post.length - 4, Math.floor(2500 / binHz));
    let kb = -1, ab = 0;
    for (let k = kLo; k <= kHi; k++) {
      const a = post[k]; if (a <= ab || a < post[k - 1] || a < post[k + 1] || a < post[k - 3] * 1.6 || a < post[k + 3] * 1.6) continue;
      if (a < (this.nfL[k] || 1e-7) * 3.2) continue; // almeno 10 dB sul rumore
      if (a < Math.max(pre[k - 1] || 0, pre[k], pre[k + 1] || 0) * 2) continue; // cresciuto di almeno 6 dB
      kb = k; ab = a;
    }
    if (kb < 0) return { ok: true, f: null };
    const f = kb * binHz;
    const ok = exp.some(e => { const f0 = this.fq(e), h = Math.round(f / f0); return h >= 1 && h <= 40 && Math.abs(f - h * f0) <= Math.max(1.5 * binHz, Math.min(h * f0 * 0.03, f0 * 0.25)); });
    return { ok, f: Math.round(f) };
  },
  tonNeed() { return { bassa: 15, media: 11, alta: 8 }[this.sensName] || 11; },
  tick() {
    if (!this.on || this.riparto || this.guasto) return;
    const ctx = Audio.ctx, now = ctx.currentTime, vero = performance.now();
    // l'orologio dell'audio deve camminare: se resta fermo lo sveglio, e se non basta riparto
    if (!this.orol || this.orol.t !== now) { this.orol = { t: now, da: vero }; if (this.fermoAvviso) { this.fermoAvviso = false; avvisoOff(); } }
    else if (vero - this.orol.da > 400) {
      if (ctx.state !== 'running' && ctx.resume) ctx.resume().catch(() => {});
      if (this.nfL == null) { if (vero - this.orol.da > 1200) this.riparti('fermo'); }
      else if (vero - this.orol.da > 2000 && !this.fermoAvviso) { this.fermoAvviso = true; avviso('L\'audio del telefono si è fermato: premi Fine e ricomincia.'); logProblema('orologio audio fermo', ctx.state); }
      return;
    }
    this.anS.getFloatFrequencyData(this.fS);
    this.anL.getFloatFrequencyData(this.fL);
    const t0 = performance.now(); this.nt = (this.nt || 0) + 1;
    // lo spettro grande si tiene in dB (copia veloce) e si converte solo quando serve
    const dB = Float32Array.from(this.fL); let bigL = null; const big = () => bigL || (bigL = lin(dB));
    this.ring.push({ t: now, db: dB }); while (this.ring.length && now - this.ring[0].t > 0.5) this.ring.shift();
    // livello nella banda della chitarra (70–5000 Hz), in dB di potenza
    const nb = Math.min(this.fS.length, Math.round(5000 / (this.sr / this.anS.fftSize)));
    let pw = 0; for (let i = 2; i < nb; i++) pw += Math.pow(10, Math.max(-140, this.fS[i]) / 10);
    const lev = 10 * Math.log10(pw + 1e-14);
    // silenzio "digitale" (zeri esatti): non è la stanza, è il telefono che ha tolto il microfono
    if (this.fS[3] === -Infinity && this.fS[40] === -Infinity && this.fS[100] === -Infinity) {
      if (this.zeroDa == null) this.zeroDa = now;
      else if (this.nfL == null) { if (now - this.zeroDa > 1.2) this.riparti('muto'); }
      else if (now - this.zeroDa > 1 && !this.zeroAvviso) { this.zeroAvviso = true; avviso('Il telefono ha tolto il microfono a Corde (schermo spento o app in secondo piano). Tieni Corde aperta e lo schermo acceso, poi ricomincia.'); logProblema('microfono muto (zeri)', Math.round(now - this.tStart) + ' s'); this.log.push({ t: +(now - this.tStart).toFixed(2), via: 'microfono muto' }); }
      return;
    } else if (this.zeroDa != null) { this.zeroDa = null; this.zeroAvviso = false; avvisoOff(); this.wakeOn(); }
    const X = this.nuovo ? CREATURA.geni : { salto: 2.2, saltoMin: 60, cresce: 2.5, prima: 0.09, riposo: 0.12, volume: 0, attesa: 0.11, rete: 6 };
    this.levHist.push({ t: now, lev }); while (this.levHist.length && now - this.levHist[0].t > 0.3) this.levHist.shift();
    const pct = v => Math.max(0, Math.min(100, (v + 90) * 1.25));
    $('liveLvl').style.width = pct(lev) + '%';
    // 1) i primi 1,2 s: misuro il rumore di fondo (niente note)
    if (this.nfL == null) {
      if (this.nt % 3 === 0) this.cal.push({ lev, L: big() });
      if (now < this.calUntil || this.cal.length < 20) return; // servono abbastanza misure vere (all'inizio il microfono può tacere)
      const levs = this.cal.map(c => c.lev).sort((a, b) => a - b); this.nfLev = levs[Math.floor(levs.length / 2)];
      this.nfL = new Float32Array(dB.length);
      for (let i = 0; i < dB.length; i++) { const v = this.cal.map(c => c.L[i]).sort((a, b) => a - b); this.nfL[i] = v[Math.floor(v.length / 2)] * 1.5 + 1e-7; }
      this.cal = null; this.ring = [];
      $('liveSoglia').style.left = pct(this.nfLev + this.sens.lev) + '%';
      if (this.mode === 'tempo') { Audio.play(this.countIn, 44100); this.t0 = now + this.spq * 4; this.show('Pronti…'); }
      else this.show();
      return;
    }
    if (this.or7) { // creatura 7: orecchio suo, poi la solita testa che segue lo spartito
      const z = this.or7; z.an.getFloatTimeDomainData(z.buf);
      for (const e of z.o.senti(z.buf, Math.round(now * this.sr))) { const l = { t: +(e.t - this.tStart).toFixed(2), pos: this.pos, top: e.top, p: +e.p.toFixed(2) }; this.log.push(l); this.segPasso(e.t, e, { cents: null }, l); if (!this.on) return; }
      this.calc = (this.calc || 0) * 0.98 + (performance.now() - t0) * 0.02; return;
    }
    // 2) il rumore si aggiorna piano, solo quando è davvero silenzio
    if (lev < this.nfLev + 4 && now - this.lastOn > 1 && this.nt % 5 === 0) {
      this.nfLev = this.nfLev * 0.975 + lev * 0.025; const b = big();
      for (let i = 0; i < b.length; i++) this.nfL[i] = this.nfL[i] * 0.975 + b[i] * 1.5 * 0.025;
      $('liveSoglia').style.left = pct(this.nfLev + this.sens.lev) + '%';
    }
    const before = this.levHist[0] ? Math.min(...this.levHist.filter(h => now - h.t > 0.06).map(h => h.lev).concat([lev])) : lev;
    const pk = lev;
    let fx = 0; if (this.prevS) for (let i = 2; i < nb; i++) { const d = Math.max(-100, this.fS[i]) - Math.max(-100, this.prevS[i]); if (d > 0) fx += d; }
    this.prevS = Float32Array.from(this.fS);
    this.flux.push(fx); if (this.flux.length > 60) this.flux.shift();
    const med = this.flux.slice().sort((a, b) => a - b)[Math.floor(this.flux.length / 2)] || 0;
    const thr = Math.max(med * X.salto, X.saltoMin * nb / 100);
    // 3) un attacco: il flusso salta, il livello supera il rumore ed è appena cresciuto (che sia una nota lo decide judge, dai toni)
    if (fx > thr && now - this.lastOn > X.riposo && pk > this.nfLev + this.sens.lev + X.volume && lev - before >= X.cresce) {
      this.lastOn = now; if (this.conf) this.verifica(big(), now, true);
      const pre = lin((this.ring.find(r => r.t >= now - X.prima) || this.ring[0]).db);
      this.pending.push({ t: now, pre, lev: lev - this.nfLev });
      Studio.active();
    }
    if (this.conf) this.verifica(big(), now, false);
    if (this.evConf && now - this.evConf.at >= 0.14) {
      const e = this.evConf, p = this.pitch(big(), e.m, e.h); this.evConf = null;
      if (p && Math.abs(p.cents - e.cents) <= 25 && p.a > e.a * 0.18) { this.ev.push({ t: e.t, n: e.n }); if (this.ev.length > 5) this.ev.shift(); }
    }
    // giudica gli attacchi dopo 110 ms
    while (this.pending.length && now - this.pending[0].t >= X.attesa) { const o = this.pending.shift(), r = this.ring.find(r => r.t >= o.t + 0.05); this.onset(o, big(), r && now - r.t >= 0.04 ? lin(r.db) : null); }
    // 4) rete di sicurezza (al tuo passo e taratura): se l'attacco mi è sfuggito ma la nota attesa ora c'è
    //    ed è cresciuta di almeno 6 dB rispetto a 0,2 s fa, la conto lo stesso
    if ((this.mode === 'aspetta' || this.mode === 'tara') && this.nt % 5 === 0 && !this.pending.length && !this.conf && now - (this.acceptedAt || 0) > 0.25 && now - this.lastOn > 0.15 && pk > this.nfLev + this.sens.lev) {
      const g = this.groups[this.pos], old = this.ring.find(r => r.t >= now - 0.2);
      if (g && old && now - old.t > 0.15 && old.t >= (this.acceptedAt || 0) + 0.2) { // il confronto parte da dopo la nota precedente
        const pre = lin(old.db), post = big(), r = this.ring.find(r => r.t >= now - 0.06), mid = r && now - r.t >= 0.04 ? lin(r.db) : null;
        // se la nota attesa è una ripetizione (facile da perdere), guardo anche quella dopo
        const pg = this.groups[this.pos - 1], rip = pg && g.notes.every(n => pg.notes.some(z => z.midi === n.midi));
        for (const cg of rip && this.groups[this.pos + 1] ? [g, this.groups[this.pos + 1]] : [g]) {
          const nn = cg.notes[cg.notes.length > 1 ? 1 : 0], th = this.mode === 'tara' ? { snr: SENS.alta.snr, harm: [1, 2, 3, 4] } : Tara.forNote(nn, this.sensName);
          const bd = this.band(pre, post, nn.midi, th.harm);
          if (bd.rise >= X.rete && bd.snr >= th.snr && this.judge(pre, post, cg, mid).ok) { this.lastOn = now; this.onset({ t: now, pre, lev: lev - this.nfLev, via: 'presenza' }, post, mid); break; }
        }
      }
    }
    if (this.mode === 'tempo') this.clock(now);
    const dt = performance.now() - t0; this.calc = (this.calc || dt) * 0.95 + dt * 0.05;
  },
  onset(o, post, mid) {
    this.lastBand = null;
    try { this.onsetCore(o, post, mid); } finally {
      const b = this.lastBand;
      if (b) $('liveDbg').textContent = `ultimo attacco: ${C.noteName(b.m)} ${!b.ton.ok ? 'non è una nota' : b.tun && !b.tun.ok ? 'stonata o instabile (voce?)' : b.snr >= b.need ? 'sentita' : 'debole'} (+${Math.round(b.snr)} dB sul rumore, ${b.ton.cnt} armoniche nette) · calcolo ${(this.calc || 0).toFixed(1)} ms`;
      this.log.push({ t: +(o.t - this.tStart).toFixed(2), pos: this.pos, via: o.via || 'attacco', lev: Math.round(o.lev), ...(b ? { m: b.m, snr: Math.round(b.snr), rise: Math.round(b.rise), need: b.need, ton: b.ton, tun: b.tun, nmf: b.nmf } : {}) }); window.__live = this.log;
    }
  },
  onsetCore(o, post, mid) {
    if (this.mode === 'tara') {
      const g = this.groups[this.pos]; if (!g) return;
      if (o.t < (this.acceptedAt || 0) + 0.3) return;
      const j = this.judge(o.pre, post, g, mid); if (!j.ok) { this.flash(g); return; }
      const mis = this.misura(post, g.notes[0].midi, o.lev);
      this.conferma(o, g, post, () => { this.taraRes[g.notes[0].string] = mis; this.acceptedAt = o.t; this.mark(g, 'ok'); this.next(); }); return;
    }
    if (this.mode === 'aspetta') {
      const g = this.groups[this.pos]; if (!g) return;
      if (o.t < (this.acceptedAt || 0) + 0.16) return; // coda dell'attacco appena accettato
      { // le note che sento davvero in questo attacco, a prescindere da cosa mi aspetto (per il riaggancio)
        const sc = this.scomponi(o.pre, post), mx = Math.max(...Object.values(sc.share)), need = { bassa: 0.18, media: 0.12, alta: 0.08 }[this.sensName] || 0.12;
        const n = sc.fit >= 0.3 ? Object.entries(sc.share).filter(([, v]) => v >= need && v >= 0.45 * mx).map(([z]) => +z) : [];
        // entra nella memoria del riaggancio solo se 0,14 s dopo ha ancora lo stesso tono (niente voci)
        if (n.length) { const m = n.reduce((a, b) => (sc.share[b] > sc.share[a] ? b : a)), p = this.pitch(post, m); if (p) this.evConf = { t: o.t, n, m, h: p.h, cents: p.cents, a: p.a, at: Audio.ctx.currentTime }; }
      }
      const j = this.judge(o.pre, post, g, mid);
      const prev = this.groups[this.pos - 1];
      if (j.ok) { this.cand = null; this.conferma(o, g, post, () => { this.miss = 0; this.mark(g, g.tries ? 'fatica' : 'ok'); this.acceptedAt = o.t; this.next(); }); return; }
      // 1) ordine libero dentro lo stesso tempo (es. terzine a-m-i invece di a-i-m) e note ripetute "inghiottite"
      this.miss = (this.miss || 0) + 1;
      for (let i = this.pos + 1; i <= this.pos + 4 && i < this.groups.length; i++) {
        const h = this.groups[i]; if (h.done) continue;
        const salto = this.groups.slice(this.pos, i).filter(x => !x.done);
        // entro un quarto dalla nota attesa (note veloci: semicrome, terzine) l'ordine è libero, al massimo 2 note più avanti
        const stessoTempo = h.q - g.q < 1 && salto.length <= 2;
        const ripetute = salto.every(x => { const y = this.groups[x.i - 1]; return y && x.notes.every(n => y.notes.some(z => z.midi === n.midi)); });
        if (!stessoTempo && !ripetute) continue;
        if (this.judge(o.pre, post, h, mid).ok) {
          this.conferma(o, h, post, () => {
            this.miss = 0; this.mark(h, 'ok'); this.acceptedAt = o.t;
            if (!stessoTempo) { for (const x of salto) if (!x.done) this.mark(x, 'fatica'); this.pos = i; this.next(); }
            else if (this.groups.slice(this.pos + 1, i + 1).filter(x => x.done).length >= 2) { this.mark(g, 'manca'); this.next(); } // ti ho sentito suonare due note dopo questa: l'hai saltata, vado avanti
            else this.show();
          }); return;
        }
      }
      // 2) riaggancio: allineo le ultime note sentite (dalla scomposizione) con le prossime 12 posizioni dello spartito
      //    (programmazione dinamica, l'ordine conta). Se almeno 2 combaciano in ordine, l'ultima compresa, ti seguo lì.
      if (this.miss >= 2 && this.ev.length >= 2) {
        const E = this.ev.filter(e => o.t - e.t < 6), P = []; if (E.length < 2) E.length = 0;
        for (let i = this.pos; i <= this.pos + 24 && i < this.groups.length; i++) if (!this.groups[i].done) P.push(i);
        const nE = E.length, nP = P.length, D = Array.from({ length: nE + 1 }, () => new Array(nP + 1).fill(0));
        const mt = (e, i) => this.groups[i].notes.some(n => e.n.includes(n.midi));
        for (let x = 1; x <= nE; x++) for (let y = 1; y <= nP; y++) D[x][y] = Math.max(D[x - 1][y], D[x][y - 1], mt(E[x - 1], P[y - 1]) ? D[x - 1][y - 1] + 1 : 0);
        let best = -1;
        // servono 3 note che combaciano, oppure le ultime 2 suonate che sono 2 posizioni consecutive dello spartito
        if (nE >= 2) for (let y = 1; y <= nP; y++) { // la posizione più vicina: lo spartito si ripete
          if (!mt(E[nE - 1], P[y - 1])) continue;
          const k = D[nE - 1][y - 1] + 1, coppia = y >= 2 && mt(E[nE - 2], P[y - 2]);
          if (k >= 3 || coppia) { best = y; break; }
        }
        if (best > 0) {
          // ricostruisco quali posizioni hanno combaciato, per colorarle giuste
          const okSet = new Set([P[best - 1]]); let x = nE - 1, y = best - 1;
          while (x > 0 && y > 0) { if (mt(E[x - 1], P[y - 1]) && D[x][y] === D[x - 1][y - 1] + 1) { okSet.add(P[y - 1]); x--; y--; } else if (D[x - 1][y] >= D[x][y - 1]) x--; else y--; }
          const target = P[best - 1];
          if (target > this.pos) {
            this.conferma(o, this.groups[target], post, () => {
              for (let k = this.pos; k <= target; k++) { const g2 = this.groups[k]; if (!g2.done) this.mark(g2, okSet.has(k) ? 'ok' : 'manca'); }
              this.miss = 0; this.acceptedAt = o.t; this.pos = target; this.ev = []; this.next();
            }); return;
          }
        }
      }
      if (j.wrong != null && !(prev && prev.notes.some(n => n.midi === j.wrong) && o.t - (this.acceptedAt || 0) < 0.5)) { g.tries++; g.wrong = j.wrong; this.flash(g); this.show(); }
    } else {
      // a tempo: l'attacco va alla nota attesa più vicina, ancora aperta
      const spq = 60 / this.bpm, tq = (o.t - 0.11 * 0 - this.t0) / spq;
      let best = null, bd = 1e9;
      for (let i = Math.max(0, this.pos - 2); i < Math.min(this.groups.length, this.pos + 4); i++) { const g = this.groups[i]; if (g.done) continue; const d = Math.abs(g.q - tq) * spq; if (d < bd) { bd = d; best = g; } }
      if (!best || bd > 0.35) return;
      const j = this.judge(o.pre, post, best, mid);
      const dev = Math.round(((tq - best.q) * spq - 0.03) * 1000);
      if (j.ok) this.mark(best, Math.abs(dev) > 120 ? 'tardi' : 'ok', { dev });
      else if (j.wrong != null) this.mark(best, 'sbagliata', { dev, wrong: j.wrong });
    }
  },
  /* conferma: 0,14 s dopo la nota deve avere ancora lo stesso tono (una corda resta ferma, una voce scivola) */
  conferma(o, g, post, ok) {
    const nn = g.notes.reduce((a, b) => b.midi > a.midi ? b : a), p = this.pitch(post, nn.midi);
    if (!p) { ok(); return; }
    // controllo l'armonica più forte e anche la più bassa sopra 150 Hz (la "base" della nota): devono restare ferme tutte e due
    const f0 = this.fq(nn.midi), hb = f0 >= 150 ? 1 : f0 * 2 >= 150 ? 2 : f0 * 3 >= 150 ? 3 : 4;
    const hs = [{ h: p.h, cents: p.cents, a: p.a }];
    if (hb !== p.h) { const q = this.pitch(post, nn.midi, hb); hs.push(q ? { h: hb, cents: q.cents, a: q.a } : { h: hb, cents: null }); }
    this.conf = { o, g, m: nn.midi, hs, at: Audio.ctx.currentTime, ok };
  },
  verifica(spec, now, forzata) {
    const c = this.conf; if (!c) return; if (!forzata && now - c.at < 0.14) return;
    this.conf = null;
    let peggio = 0, sparita = false;
    for (const x of c.hs) {
      const p = this.pitch(spec, c.m, x.h);
      if (x.cents == null || !p || p.a < x.a * 0.18) { sparita = true; continue; }
      peggio = Math.max(peggio, Math.abs(p.cents - x.cents));
    }
    const tenuta = now - c.at < 0.05 || (!sparita && peggio <= 25);
    const r = this.log.slice().reverse().find(x => x.t === +(c.o.t - this.tStart).toFixed(2)); if (r) r.conferma = sparita ? 'sparita' : Math.round(peggio);
    if (tenuta) { this.impara(c.m, c.hs[0].cents); c.ok(); }
    else { $('liveDbg').textContent = `ultimo attacco: ${C.noteName(c.m)} non confermata (il tono ${sparita ? 'non è rimasto' : 'si è spostato di ' + Math.round(peggio) + ' cents'}: voce o rumore?)`; this.flash(c.g); }
  },
  next() {
    this.pos++; while (this.pos < this.groups.length && this.groups[this.pos].done) this.pos++;
    if (this.pos >= this.groups.length) { this.show(); setTimeout(() => this.stop(), 400); return; }
    this.cursorTo(this.pos); this.show();
  },
  clock(now) {
    if (!this.t0) return;
    const spq = 60 / this.bpm, tq = (now - this.t0) / spq;
    if (tq < 0) { this.show('Pronti… ' + Math.ceil(-tq)); return; }
    // le note scadute senza attacco giusto: mancanti
    while (this.pos < this.groups.length && this.groups[this.pos].q * spq < tq * spq - 0.4) { const g = this.groups[this.pos]; if (!g.done) this.mark(g, 'manca'); this.pos++; }
    while (this.pos < this.groups.length && this.groups[this.pos].done) this.pos++;
    const cur = this.groups.findIndex(g => g.q > tq - 0.05); this.cursorTo(cur < 0 ? this.groups.length : cur);
    this.show();
    const last = this.groups[this.groups.length - 1];
    if (tq * spq > (last.q + last.notes[0].durQ) * spq + 0.8) this.stop();
  },
  /* taratura: armoniche sul rumore e intonazione di una corda a vuoto */
  misura(post, midi, lev) {
    const binHz = this.sr / this.anL.fftSize, f0 = 440 * Math.pow(2, (midi - 69) / 12), snrH = []; let bestC = null, bestS = -99;
    for (let h = 1; h <= 6; h++) {
      const b = Math.round(f0 * h / binHz); let a = 0, k0 = b; for (let k = b - 2; k <= b + 2; k++) if (post[k] > a) { a = post[k]; k0 = k; }
      const snr = 20 * Math.log10(a / (this.nfL[k0] || 1e-7)); snrH.push(Math.round(snr));
      if (h <= 4 && snr > bestS) { const y0 = Math.log(post[k0 - 1] + 1e-9), y1 = Math.log(post[k0] + 1e-9), y2 = Math.log(post[k0 + 1] + 1e-9); const d = 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2 || 1e-9); bestS = snr; bestC = Math.round(1200 * Math.log2((k0 + d) * binHz / h / f0)); }
    }
    return { snrH, lev: Math.round(lev), cents: bestC };
  },
  taraFine() {
    const c = this.taraRes, n = Object.keys(c).length;
    if (n < 6) { avviso(`Taratura incompleta (${n} corde su 6): rifalla quando vuoi.`); return; }
    Tara.set({ data: new Date().toISOString().slice(0, 10), corde: c });
    const stonate = Object.entries(c).filter(([, v]) => v.cents != null && Math.abs(v.cents) > 15).map(([k, v]) => `${k}ª ${v.cents > 0 ? 'crescente' : 'calante'} di ${Math.abs(v.cents)} cent`);
    const deb = Object.entries(c).filter(([, v]) => Math.max(...v.snrH) < 25).map(([k]) => k + 'ª');
    toast('Taratura salvata: d\'ora in poi le soglie sono quelle della tua chitarra.');
    $('taraInfo').textContent = `Tarata il ${new Date().toLocaleDateString('it-IT')}. ` + (stonate.length ? 'Accordatura: sembra ' + stonate.join(', ') + ' (controlla con l\'accordatore). ' : 'Accordatura a posto. ') + (deb.length ? `Corde che sento poco: ${deb.join(', ')} (avvicina il telefono).` : '');
    logProblema('taratura ' + JSON.stringify(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [Math.max(...v.snrH), v.lev, v.cents]]))));
  },
  skip() { const g = this.groups[this.pos]; if (!g) return; this.mark(g, 'manca'); this.next(); },
  async finish() {
    const st = Studio, rs = this.results;
    const per = st.score && C.expand(st.score, $('ritornelli').checked, st.range()).measures.map(m => {
      const r = rs.filter(x => x.k === m.k); const ok = r.filter(x => x.status === 'ok').length;
      return { measure: m.measure, k: m.k, notes: r.length, ok, acc: r.length ? ok / r.length : 1, rhythmOff: r.filter(x => x.rhythm).length, bpm: null };
    });
    const total = rs.length, ok = rs.filter(x => x.status === 'ok').length, timed = rs.filter(x => x.dev != null);
    const res = { notes: rs, measures: per, summary: { total, ok, acc: total ? ok / total : 0, rhythm: timed.length ? timed.filter(x => !x.rhythm).length / timed.length : null, bpm: this.mode === 'tempo' ? this.bpm : null, steadiness: null, seconds: 0, live: this.mode } };
    st.result = res; st.recBlob = null;
    if (st.osmd) st.colorOsmd(); else st.drawTab();
    st.showResult(res, true);
    $('rTitolo').textContent = this.mode === 'aspetta' ? 'Com\'è andata (dal vivo, al tuo passo)' : 'Com\'è andata (dal vivo, a tempo)';
    await st.saveResult(res);
    if (Drill.on) { Drill.after(res); return; }
    $('risultati').scrollIntoView({ behavior: 'smooth' });
  }
};

/* ---------------- Ascolto nuovo (prova): la creatura ----------------
   Segue lo spartito tenendo vive tutte le ipotesi su dove sei; allenata su chitarre vere (GuitarSet); scelta il 30/12/2026 perche' sulle registrazioni di Danilo non perde il filo.
   Vale solo in "Aspetta me" e solo se l'interruttore è acceso. L'ascolto classico resta identico. */
const CREATURE = {
  6: { nome: 'creatura 6 (tempo)', geni: {segui: 1, schiaccia: 0.6, spiega: 0.2, attesa: 0.11, tenuta: 0.02, fermo: 18, resta: 0.18, salto: 1.6, saltoMin: 35, cresce: 0, prima: 0.06, cala: 0.3, togli: 0.7, stonatura: 30, forza: -6, riposo: 0.07, volume: -4, rete: 99, falso: 6, peso: 6, meta: 0.4, misto: 0.3, pieno: 0.2, sbaglio: 6, ritmo: 2, pausa: 0.5, ripeti: 3, salta: 0, lontano: 20, margine: 0, margineSalto: 0, finestra: 4096, fila: 4, vicino: 4, tetto: 20, distanza: 2} },
  // la 7 ha un orecchio-modello suo (orecchio7.js); qui ci sono i geni della testa, riallenata su quell'orecchio (31/12/2026)
  7: { nome: 'creatura 7 (orecchio nuovo)', orecchio: true, geni: {segui: 1, schiaccia: 0.6, spiega: 0.2, attesa: 0.11, tenuta: 0.02, fermo: 18, resta: 0.18, salto: 1.6, saltoMin: 35, cresce: 0, prima: 0.06, cala: 0.3, togli: 0.7, stonatura: 30, forza: -6, riposo: 0.07, volume: -4, rete: 99, falso: 6, peso: 6, meta: 0.5, misto: 0.6, pieno: 0.8, sbaglio: 6, ritmo: 2, pausa: 1, ripeti: 3, salta: 1.8, lontano: 14, margine: 0.5, margineSalto: 0, finestra: 4096, fila: 4, vicino: 4, tetto: 5, distanza: 2} }
};
const CREATURA = { nome: CREATURE[6].nome, geni: { ...CREATURE[6].geni } };
function scegliCreatura(n) { const c = CREATURE[n === '7' && window.Orecchio7 ? 7 : 6]; CREATURA.nome = c.nome; CREATURA.orecchio = !!c.orecchio; Object.assign(CREATURA.geni, c.geni); }
{
  const PAR = CREATURA.geni;
  Live.dimentica = function (g) { this.results = this.results.filter(x => !g.notes.some(n => n.k === x.k && n.midi === x.midi && n.startQ === x.startQ)); };
  Live.cursoreDaCapo = function () { const st = Studio; this.cpos = 0; try { if (st.osmd && this.stops) st.osmd.cursor.reset(); } catch {} };
  const LOG0 = -1e9;
  Live.segInit = function () { const n = this.groups.length; this.sg = { A: new Float64Array(n + 1).fill(LOG0), T: new Float64Array(n + 1).fill(-1), storia: [], spq: 60 / (this.bpm || 80), dt: [], tpl: new Map(), alt: [...new Set(this.groups.flatMap(g => g.notes.map(x => x.midi)))] }; this.sg.A[0] = 0; };
  /* quali note spiegano l'energia nuova (stessa scomposizione in pettini, su tutte le note del brano vicine e i loro vicini) */
  Live.segNote = function (pre, post) {
    const S = this.sg, binHz = this.sr / this.anL.fftSize, kLo = Math.ceil(60 / binHz), K = Math.floor(3000 / binHz) - kLo + 1, p = PAR.schiaccia;
    const x = new Float64Array(K); let xx = 0; for (let k = 0; k < K; k++) { const v = Math.max(0, Math.pow(post[k + kLo], p) - PAR.togli * Math.pow(pre[k + kLo], p)); x[k] = v; xx += v * v; }
    const c = []; for (const m of S.alt) for (const d of [0, -1, 1]) if (!c.includes(m + d)) c.push(m + d);
    const T = c.map(m => { const f0 = this.fq(m), key = m + '_' + f0.toFixed(1); let t = S.tpl.get(key); if (t) return t; t = new Float64Array(K); for (let h = 1; h <= 16 && f0 * h < 3000; h++) { const q = f0 * h / binHz - kLo, sg = 1.3 + q * 0.003, w = Math.pow(h, -PAR.cala); for (let k = Math.max(0, Math.floor(q - 3 * sg)); k <= Math.min(K - 1, Math.ceil(q + 3 * sg)); k++) t[k] += w * Math.exp(-0.5 * ((k - q) / sg) ** 2); } let n = 0; for (let k = 0; k < K; k++) { t[k] = Math.pow(t[k], p); n += t[k] * t[k]; } n = Math.sqrt(n) || 1; for (let k = 0; k < K; k++) t[k] /= n; if (S.tpl.size > 400) S.tpl.clear(); S.tpl.set(key, t); return t; });
    // scelgo prima le 14 note piu' promettenti, poi divido l'energia fra loro
    const X = T.map(t => { let s = 0; for (let k = 0; k < K; k++) s += t[k] * x[k]; return s; });
    const id = X.map((_, i) => i).sort((a, b) => X[b] - X[a]).slice(0, 14), C = id.length, a = new Float64Array(C).fill(Math.sqrt(xx / C) || 1e-9), M = id.map(i => id.map(j => { let s = 0; const u = T[i], v = T[j]; for (let k = 0; k < K; k++) s += u[k] * v[k]; return s; }));
    for (let it = 0; it < 60; it++) for (let i = 0; i < C; i++) { let d = 1e-12; for (let j = 0; j < C; j++) d += M[i][j] * a[j]; a[i] *= X[id[i]] / d; }
    let rr = 0; for (let k = 0; k < K; k++) { let y = 0; for (let i = 0; i < C; i++) y += a[i] * T[id[i]][k]; rr += (x[k] - y) ** 2; }
    const q = {}; let mx = 1e-12, tot = 1e-12, top = null; id.forEach((i, j) => { const v = a[j] * a[j]; q[c[i]] = v; tot += v; if (v > mx) { mx = v; top = c[i]; } });
    return { q, mx, tot, top, fit: 1 - rr / (xx || 1e-12) };
  };
  const vecchioOnset = Live.onset, vecchiaVerifica = Live.verifica;
  Live.onset = function (o, post, mid) {
    if (!this.nuovo) return vecchioOnset.call(this, o, post, mid);
    const e = this.segNote(o.pre, post), l = { t: +(o.t - this.tStart).toFixed(2), pos: this.pos, top: e.top, fit: +e.fit.toFixed(2) }; this.log.push(l);
    if (e.fit < PAR.spiega || e.top == null) { l.no = 'non e\' una nota'; return; }
    const b = this.band(o.pre, post, e.top); l.snr = Math.round(b.snr); if (b.snr < this.sens.snr + PAR.forza) { l.no = 'debole'; return; }
    const p = this.pitch(post, e.top); if (!p || Math.abs(p.cents) > PAR.stonatura) { l.no = 'stonata'; return; }
    this.conf = { seg: true, o, e, p, l, at: Audio.ctx.currentTime };
  };
  Live.verifica = function (spec, now, forzata) {
    const c = this.conf; if (!c) return; if (!c.seg) return vecchiaVerifica.call(this, spec, now, forzata);
    if (!forzata && now - c.at < PAR.tenuta) return; this.conf = null;
    if (now - c.at > 0.02) { const p = this.pitch(spec, c.e.top, c.p.h); if (!p || p.a < c.p.a * PAR.resta || Math.abs(p.cents - c.p.cents) > PAR.fermo) { c.l.no = 'non resta ferma'; return; } }
    this.segPasso(c.o.t, c.e, c.p, c.l);
  };
  Live.segPasso = function (t, e, p, l) {
    const S = this.sg, G = this.groups, n = G.length, A = S.A, N = new Float64Array(n + 1), T = new Float64Array(n + 1), B = new Int16Array(n + 1).fill(-1), buona = new Uint8Array(n + 1);
    // B = da dove vengo (-1: resto dov'ero, il suono non era una nota dello spartito)
    for (let i = 0; i <= n; i++) { N[i] = A[i] - PAR.falso; T[i] = S.T[i]; }
    let bestJ = 0; for (let i = 1; i <= n; i++) if (A[i] > A[bestJ]) bestJ = i;
    for (let i = 1; i <= n; i++) {
      const g = G[i - 1]; let m = 0, q = 0; for (const x of g.notes) { const v = e.q[x.midi] || 0; q += v; m += Math.min(1, v / e.mx / PAR.pieno); } m /= g.notes.length;
      const s = PAR.misto * m + (1 - PAR.misto) * q / e.tot; let ob = PAR.peso * (s - PAR.meta), ok = s >= PAR.meta; if (ob < -PAR.sbaglio) ob = -PAR.sbaglio;
      const prova = (j, costo) => { if (A[j] <= LOG0 / 2) return; let v = A[j] + ob - costo; if (j > 0 && i > j && S.T[j] > 0 && PAR.ritmo > 0) { const at = (g.q - G[j - 1].q) * S.spq, r = Math.log2(Math.max(0.03, t - S.T[j]) / Math.max(0.03, at)); v -= PAR.ritmo * Math.min(PAR.tetto || 2.5, r * r * (r > 0 ? PAR.pausa : 1)); } if (PAR.distanza > 0 && i - j !== 1 && i !== j) v -= PAR.distanza * Math.abs(g.q - (j > 0 ? G[j - 1].q : 0)) / 4; if (v > N[i]) { N[i] = v; T[i] = t; B[i] = j; buona[i] = ok ? 1 : 0; } };
      prova(i - 1, 0); prova(i, PAR.ripeti); for (let d = 2; d <= 4 && i - d >= 0; d++) prova(i - d, PAR.salta * (d - 1)); if (Math.abs(i - bestJ) > 1) prova(bestJ, PAR.lontano);
    }
    let b = 0; for (let i = 1; i <= n; i++) if (N[i] > N[b]) b = i;
    let sec = LOG0; for (let i = 0; i <= n; i++) if (i !== b && N[i] > sec) sec = N[i];
    const mx = N[b]; for (let i = 0; i <= n; i++) N[i] = Math.max(LOG0, N[i] - mx); S.A = N; S.T = T; S.storia.push({ B, buona, t }); if (S.storia.length > 12) S.storia.shift();
    l.stato = b - 1; l.margine = +(mx - sec).toFixed(1);
    if (B[b] < 0 || !buona[b]) { if (this.groups[this.pos] && !buona[b]) this.flash(this.groups[this.pos]); return; }
    const salto = b - 1 - this.pos; if (mx - sec < (salto === 0 ? PAR.margine : PAR.margineSalto)) return;
    // si sposta lontano solo dopo PAR.fila note giuste di seguito
    if (PAR.fila > 0 && Math.abs(salto) > PAR.vicino) { let i2 = b, f = 0; for (let h = S.storia.length - 1; h >= 0 && i2 > 0; h--) { const w = S.storia[h], j = w.B[i2]; if (j < 0) continue; if (w.buona[i2]) f++; if (i2 - j !== 1) break; i2 = j; } if (f < PAR.fila) { l.no = 'aspetto: forse sei al ' + b; return; } }
    this.impara(e.top, p.cents);
    // ripercorro la strada migliore: le note combaciate diventano giuste, quelle scavalcate mancano
    const cam = new Set(); let i = b, ult = null; for (let h = S.storia.length - 1; h >= 0 && i > 0; h--) { const w = S.storia[h], j = w.B[i]; if (j < 0) continue; if (w.buona[i]) { cam.add(i); if (ult && ult.i > i && ult.i - i <= 2) { const dq = G[ult.i - 1].q - G[i - 1].q, dt = ult.t - w.t; if (h >= S.storia.length - 3 && dq > 0 && dt > 0) { S.dt.push(dt / dq); if (S.dt.length > 7) S.dt.shift(); } } ult = { i, t: w.t }; } if (j >= i) { if (j > i) break; continue; } i = j; }
    if (S.dt.length >= 2) S.spq = Math.max(0.1, Math.min(4, med(S.dt)));
    if (salto < -1) for (let k = b - 1; k < n; k++) { this.dimentica(G[k]); G[k].done = false; G[k].status = null; Studio.paint(this.els[this.keyOf(G[k])], null); } // sei tornato indietro: ricomincio da li'
    for (let k = Math.max(0, b - 25); k < b; k++) { const g = G[k]; if (cam.has(k + 1)) { if (!g.done || g.status === 'manca') { this.dimentica(g); this.mark(g, 'ok'); } } else if (!g.done && k >= this.pos) this.mark(g, 'manca'); }
    this.acceptedAt = t; if (b - 1 < this.pos) this.cursoreDaCapo(); this.pos = b - 1; this.miss = 0; this.next();
  };
}

/* allena le battute difficili: una battuta alla volta, a tempo, e la velocità sale quando viene pulita */
/* diagramma della mano sinistra (corde verticali, 6ª a sinistra): pallini sui tasti, o sulle corde a vuoto usate */
function diagramma(p, k) {
  const fr = p.dots.filter(d => d.f > 0).map(d => d.f), vuote = new Set(p.dots.filter(d => d.f === 0).map(d => d.s));
  const mx = fr.length ? Math.max(...fr) : 0, base = mx <= 4 ? 1 : Math.min(...fr), rows = Math.max(4, Math.min(7, mx - base + 1));
  const W = 104 * k, gx = 14 * k, x0 = 14 * k, y0 = 18 * k, gy = 17 * k, H = y0 + rows * gy + 6 * k, X = s => x0 + (6 - s) * gx;
  let g = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="posizione ${esc(p.nome)}">`;
  if (base === 1) g += `<rect x="${x0}" y="${y0 - 3 * k}" width="${5 * gx}" height="${3 * k}" fill="currentColor"/>`;
  else g += `<text x="${x0 + 5 * gx + 4 * k}" y="${y0 + gy * 0.7}" font-size="${10 * k}" fill="currentColor">${base}</text>`;
  for (let r = 0; r <= rows; r++) g += `<line x1="${x0}" x2="${x0 + 5 * gx}" y1="${y0 + r * gy}" y2="${y0 + r * gy}" stroke="currentColor" stroke-width="${0.8 * k}" opacity=".6"/>`;
  for (let s = 1; s <= 6; s++) g += `<line x1="${X(s)}" x2="${X(s)}" y1="${y0}" y2="${y0 + rows * gy}" stroke="currentColor" stroke-width="${(0.6 + (s - 1) * 0.15) * k}"/>`;
  for (const s of vuote) g += `<circle cx="${X(s)}" cy="${y0 - 9 * k}" r="${3.6 * k}" fill="none" stroke="currentColor" stroke-width="${1.2 * k}"/>`;
  for (const d of p.dots) if (d.f > 0 && d.f - base < rows) g += `<circle cx="${X(d.s)}" cy="${y0 + (d.f - base + 0.5) * gy}" r="${5.2 * k}" fill="var(--brass)"/>`;
  return g + '</svg>';
}
function posHtml(box, cur, nx) {
  const key = cur.chiave + '>' + (nx ? nx.chiave : ''); if (box.dataset.k === key) return; box.dataset.k = key;
  box.innerHTML = `<div class="pcur">${diagramma(cur, 1)}<b>${esc(cur.nome || 'melodia')}</b></div>` + (nx ? `<div class="pnext"><span class="small mute">poi</span>${diagramma(nx, 0.62)}<span class="small">${esc(nx.nome || 'melodia')}</span></div>` : '');
}
const radice = p => (p.sigla.match(/^[A-G][#b]?/) || [''])[0];
/* i cambi di posizione del brano: [battuta di partenza, arrivo, nomi] senza ripetizioni dello stesso cambio */
function cambi(P) {
  const out = [], visti = new Set();
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1]; if (!a.dots.length || !b.dots.length || a.chiave === b.chiave) continue;
    if (!a.nome || !b.nome || radice(a) === radice(b)) continue; const n = a.nome + ' → ' + b.nome; // stessa radice (Mi minore → Mi minore 7): non è un cambio
    if (visti.has(n)) continue; visti.add(n); out.push({ m: i, nome: n });
  }
  return out;
}
const Drill = {
  on: false,
  start(res) {
    this.nomi = null;
    const st = Studio, target = st.item.bpmObiettivo || +$('bpm').value;
    const off = st.range() ? st.range()[0] : 0;
    this.list = [...new Set(res.measures.filter(m => m.notes && (m.acc < 0.9 || m.rhythmOff)).sort((a, b) => a.acc - b.acc).map(m => m.measure))].slice(0, 3);
    if (!this.list.length) { toast('Nessuna battuta difficile: alza la velocità di 4 bpm.'); return; }
    Object.assign(this, { on: true, i: 0, target, full: [$('da').value, $('a').value], prevMode: $('liveMode').value });
    this.setBar(); this.go();
  },
  startCambi() {
    const st = Studio, P = st.posiz; if (!P) return;
    let L = cambi(P);
    if (!L.length) { toast('In questo brano non trovo cambi di posizione.'); return; }
    const r = st.result; // se ho l'ultima prova, prima i cambi dove la battuta d'arrivo è andata peggio
    if (r) { const acc = {}; for (const m of r.measures) acc[m.measure] = Math.min(acc[m.measure] ?? 1, m.acc); L.sort((a, b) => (acc[a.m + 1] ?? 1) - (acc[b.m + 1] ?? 1)); }
    L = L.slice(0, 4);
    Object.assign(this, { on: true, i: 0, target: st.item.bpmObiettivo || +$('bpm').value, full: [$('da').value, $('a').value], prevMode: $('liveMode').value, list: L.map(x => x.m), nomi: L.map(x => x.nome) });
    this.setBar(); this.go();
  },
  setBar() {
    const n = Studio.score.measures.length, m = this.list[this.i];
    $('da').value = m + 1; $('a').value = Math.min(n, m + 2);
    this.bpm = Math.max(30, Math.round(this.target * 0.7)); this.clean = 0; this.giro = 0;
  },
  go() {
    $('bpm').value = this.bpm; $('bpmLab').textContent = this.bpm; $('liveMode').value = 'tempo';
    this.giro++; this.status();
    Live.start();
  },
  status(extra) {
    const m = this.list[this.i], num = Studio.score.measures[m].number;
    $('drillInfo').classList.remove('hide');
    if (this.nomi) { $('drillInfo').textContent = `Cambio ${this.nomi[this.i]} (battute ${num}–${+num + 1}, ${this.i + 1} di ${this.list.length}) · giro ${this.giro} · ${this.bpm} bpm · pulite di fila ${this.clean}/3` + (extra ? ' · ' + extra : ''); return; }
    $('drillInfo').textContent = `Allenamento: battuta ${num} (${this.i + 1} di ${this.list.length}) · giro ${this.giro} · ${this.bpm} bpm · pulite di fila ${this.clean}/3` + (extra ? ' · ' + extra : '');
  },
  after(res) {
    const s = res.summary, ok = s.acc >= 0.9 && (s.rhythm == null || s.rhythm >= 0.8);
    let msg;
    if (ok) { this.clean++; if (this.bpm < this.target) { this.bpm = Math.min(this.target, this.bpm + 5); msg = 'pulita! +5 bpm'; } else msg = 'pulita a velocità piena'; }
    else { this.clean = 0; if (s.acc < 0.7) { this.bpm = Math.max(30, this.bpm - 5); msg = 'rallento di 5 bpm'; } else msg = 'quasi: riprova'; }
    if (this.clean >= 3 && this.bpm >= this.target) {
      this.i++;
      if (this.i >= this.list.length) { toast(this.nomi ? 'Cambi sistemati! Ora riprova il brano intero.' : 'Battute difficili sistemate! Ora riprova il brano intero.'); this.stopAll(); return; }
      this.setBar(); msg = this.nomi ? 'cambio fatto, passo al prossimo' : 'battuta fatta, passo alla prossima';
    }
    this.status(msg); toast(msg);
    setTimeout(() => { if (this.on && !Live.on) this.go(); }, 2500);
  },
  stopAll() {
    if (!this.on) return; this.on = false; this.nomi = null;
    $('da').value = this.full[0]; $('a').value = this.full[1]; $('liveMode').value = this.prevMode; $('drillInfo').classList.add('hide');
  }
};
$('drillBtn').onclick = () => { if (Studio.result) Drill.start(Studio.result); };
$('cambiBtn').onclick = () => Drill.startCambi();
$('taraBtn').onclick = () => { Live.wantTara = true; Live.start(); };
$('taraImp').onclick = () => { Studio.dopo = 'tara'; location.hash = '#brano-es-vuote'; };
{ const t = Tara.get(); if (t) $('taraInfo').textContent = `Tarata il ${new Date(t.data).toLocaleDateString('it-IT')}.`; }
$('liveBtn').onclick = () => Live.start();
try { $('liveSenzaCapo').checked = localStorage.getItem('corde-senzacapo') === '1'; } catch {}
$('liveSenzaCapo').onchange = () => { try { localStorage.setItem('corde-senzacapo', $('liveSenzaCapo').checked ? '1' : '0'); } catch {} };
try { $('liveCreatura').value = localStorage.getItem('corde-creatura') === '7' ? '7' : '6'; } catch {}
$('liveCreatura').onchange = () => { try { localStorage.setItem('corde-creatura', $('liveCreatura').value); } catch {} };
try { $('liveNuovo').checked = localStorage.getItem('corde-nuovo') === '1'; } catch {}
$('liveNuovo').onchange = () => { try { localStorage.setItem('corde-nuovo', $('liveNuovo').checked ? '1' : '0'); } catch {} };
$('liveStop').onclick = () => { Drill.stopAll(); Live.stop(); };
$('liveSkip').onclick = () => Live.skip();
$('diagBtn').onclick = () => {
  const d = Live.diag; if (!d) return;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const dl = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); };
  dl(d.blob, `corde-prova-${stamp}.${(d.blob.type.includes('ogg') ? 'ogg' : d.blob.type.includes('mp4') ? 'm4a' : 'webm')}`);
  setTimeout(() => dl(new Blob([JSON.stringify(d.info, null, 1)], { type: 'application/json' }), `corde-prova-${stamp}.json`), 600);
  toast('Scaricati audio e dati della prova: mandali a Claude in chat.');
};

/* frasi semplici dagli errori */
function issues(res, sc) {
  const out = [], byM = {};
  for (const n of res.notes) if (n.status !== 'ok' || n.rhythm) (byM[n.k + ':' + n.measure] = byM[n.k + ':' + n.measure] || []).push(n);
  const keys = Object.keys(byM).sort((a, b) => +a.split(':')[0] - +b.split(':')[0]);
  for (const k of keys.slice(0, 8)) {
    const ns = byM[k], num = sc.measures[ns[0].measure].number, parts = [];
    const wrong = ns.filter(n => n.status === 'sbagliata'), miss = ns.filter(n => n.status === 'manca'), weak = ns.filter(n => n.status === 'debole'), late = ns.filter(n => n.status === 'ok' && n.rhythm);
    if (wrong.length) parts.push(wrong.map(n => `${C.noteName(n.wrong)} invece di ${C.noteName(n.midi)}`).join(', '));
    if (miss.length) parts.push(`non sento ${miss.map(n => C.noteName(n.midi)).join(', ')}`);
    if (weak.length) parts.push(`${weak.map(n => C.noteName(n.midi)).join(', ')} poco ${weak.length > 1 ? 'udibili' : 'udibile'}`);
    if (late.length) parts.push(`${late.length > 1 ? 'note' : 'nota'} ${late.map(n => C.noteName(n.midi)).join(', ')} ${late[0].rhythm}`);
    out.push(`Battuta ${num}: ${parts.join('; ')}.`);
  }
  if (keys.length > 8) out.push(`…e altre ${keys.length - 8} battute con qualche imprecisione.`);
  const s = res.summary;
  if (s.steadiness != null && s.steadiness < 0.85) { const b = res.measures.filter(m => m.bpm); const lo = b.reduce((a, m) => !a || m.bpm < a.bpm ? m : a, null), hi = b.reduce((a, m) => !a || m.bpm > a.bpm ? m : a, null); if (lo && hi) out.push(`Il tempo cambia molto: ${hi.bpm} bpm alla battuta ${sc.measures[hi.measure].number}, ${lo.bpm} alla ${sc.measures[lo.measure].number}. Usa il metronomo.`); }
  return out;
}

/* analisi nel worker (se possibile) */
let worker = null;
function runAnalysis(score, audio, sr, opts, onProg) {
  return new Promise((res, rej) => {
    let ticker = setInterval(() => { const w = parseFloat($('anProg').firstElementChild.style.width) || 35; onProg(Math.min(92, w + 3)); }, 400);
    const done = (fn, v) => { clearInterval(ticker); fn(v); };
    const local = () => setTimeout(() => { try { done(res, C.analyze(score, audio, sr, opts)); } catch (e) { done(rej, e); } }, 30);
    try {
      if (!worker) worker = new Worker('worker.js');
      worker.onmessage = e => e.data.ok ? done(res, e.data.result) : done(rej, new Error(e.data.error));
      worker.onerror = () => { worker = null; local(); };
      worker.postMessage({ score, audio, sr, opts }, [audio.buffer]);
    } catch { worker = null; local(); }
  });
}

/* comandi dello studio */
$('play').onclick = () => Studio.playing ? Studio.stopAll() : Studio.play();
$('stop').onclick = () => Studio.stopAll();
$('playSolo').onclick = () => Studio.play(true);
$('soloOk').onclick = () => Studio.soloVoto(true);
$('soloRifare').onclick = () => Studio.soloVoto(false);
$('soloFine').onclick = () => { $('soloPanel').classList.add('hide'); Studio.solo = false; };
/* esporta / importa tutta la libreria in un file (spartiti, progressi, storico) */
$('esporta').onclick = async () => {
  const data = {};
  for (const col of ['brani', 'spartiti', 'sessioni']) for (const d of await Store.list(col)) { const { id, ...x } = d; data[col + '/' + id] = x; }
  const blob = new Blob([JSON.stringify({ corde: 1, esportato: localStamp(), data })], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `corde-libreria-${dayStr()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Esportati ${Object.keys(data).filter(k => k.startsWith('brani/')).length} brani.`);
};
$('fileLib').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()); if (!j || j.corde !== 1 || !j.data) throw new Error('non è una libreria di Corde');
    let n = 0;
    for (const [k, v] of Object.entries(j.data)) {
      if (!/^(brani|spartiti|sessioni)\/[^/]+$/.test(k)) continue;
      if (k.startsWith('sessioni/')) { const old = await Store.get(k); if (old) { const q = new Set((old.voci || []).map(x => x.quando + x.brano)); v.voci = [...old.voci, ...(v.voci || []).filter(x => !q.has(x.quando + x.brano))]; v.minuti = { ...(v.minuti || {}), ...(old.minuti || {}) }; } }
      await Store.set(k, v); if (k.startsWith('brani/')) n++;
    }
    S.sess = {}; await loadAll(); renderBrani(); toast(`Importati ${n} brani.`);
  } catch (err) { toast('Importazione non riuscita: ' + (err.message || err), 6000); }
};
$('bpm').oninput = () => { $('bpmLab').textContent = $('bpm').value; };
$('tutto').onclick = () => { if (!Studio.score) return; $('da').value = 1; $('a').value = Studio.score.measures.length; };
$('vista').onclick = async () => { Studio.view = Studio.view === 'spartito' ? 'tab' : 'spartito'; await Studio.draw(); if (Studio.osmd && Studio.result) Studio.colorOsmd(); };
$('recBtn').onclick = () => Studio.record();
$('fileAudio').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) Studio.analyzeBlob(f); else avviso('Nessun file scelto.'); };
$('ascoltaMe').onclick = async () => { if (!Studio.recBlob) return; try { const ab = await Audio.get().decodeAudioData(await Studio.recBlob.arrayBuffer()); const m = ab.getChannelData(0); Audio.play(new Float32Array(m), ab.sampleRate); } catch { toast('Non riesco a riprodurla'); } };
$('modifica').onclick = () => {
  const b = brano(Studio.id); if (!b) return;
  $('eTitolo').value = b.titolo || ''; $('eAutore').value = b.autore || ''; $('eCat').value = b.categoria || 'repertorio'; $('eOrdine').value = b.ordine || ''; $('eStato').value = b.statoManuale || 'auto'; $('eGen').value = genereDi(b); $('eLiv').value = b.livello || ''; $('eBpm').value = b.bpmObiettivo || 72;
  $('dlg').showModal();
};
$('dlg').addEventListener('close', async () => {
  const v = $('dlg').returnValue, id = Studio.id, b = brano(id); if (!b) return;
  if (v === 'ok') {
    const doc = { ...b, titolo: $('eTitolo').value.trim() || b.titolo, autore: $('eAutore').value.trim(), categoria: $('eCat').value, ordine: +$('eOrdine').value || null, genere: $('eGen').value, livello: +$('eLiv').value || null,
      statoManuale: $('eStato').value === 'auto' ? null : $('eStato').value, stato: ({ nuovo: 'da iniziare', studio: 'in studio', bene: 'imparato' })[$('eStato').value] || b.stato, bpmObiettivo: +$('eBpm').value || b.bpmObiettivo };
    delete doc.id; await Store.set('brani/' + id, doc); Object.assign(b, doc); Studio.item = { ...Studio.item, ...doc };
    $('sTitolo').textContent = b.titolo; toast('Salvato');
  } else if (v === 'del') {
    $('dlg').returnValue = '';
    const conf = document.createElement('dialog'); conf.innerHTML = `<p>Elimino <b>${esc(b.titolo)}</b> e il suo spartito?</p><form method="dialog" class="row" style="justify-content:flex-end"><button class="btn" value="no">No</button><button class="btn main" value="si">Elimina</button></form>`;
    document.body.append(conf); conf.showModal();
    conf.addEventListener('close', async () => {
      if (conf.returnValue === 'si') {
        const meta = await Store.get('spartiti/' + id);
        if (meta) for (let i = 0; i < meta.n; i++) await Store.del(`spartiti/${id}~${i}`);
        await Store.del('spartiti/' + id); await Store.del('brani/' + id);
        S.brani = S.brani.filter(x => x.id !== id); location.hash = '#brani'; toast('Eliminato');
      }
      conf.remove();
    });
  }
});
$('consiglio').onclick = async () => {
  const out = $('consiglioTxt');
  const sample = inClaude() ? await Promise.race([window.claude.use('sample').catch(() => null), wait(8000).then(() => null)]) : null;
  if (!sample || !Studio.result) { out.textContent = 'Consiglio non disponibile qui.'; return; }
  const r = Studio.result, s = r.summary;
  const prompt = `Sei un insegnante di chitarra classica. Un allievo adulto, che ha studiato qualche anno e sta riprendendo, ha appena suonato "${Studio.item.titolo}"${Studio.item.autore ? ' di ' + Studio.item.autore : ''}. Un'analisi automatica (che può sbagliare) ha trovato:\n- note giuste ${pct(s.acc)} (${s.ok}/${s.total}), note a tempo ${pct(s.rhythm)}, velocità ${s.bpm || '?'} bpm (obiettivo ${Studio.item.bpmObiettivo || '?'}), regolarità ${pct(s.steadiness)}\n- dettagli: ${issues(r, Studio.score).join(' ')}\nScrivi in italiano, tono diretto e incoraggiante, massimo 120 parole: 1) la cosa più importante da sistemare, 2) un modo concreto per esercitarla oggi (battute, velocità, ripetizioni), 3) un dettaglio di tecnica utile per questi errori. Niente elenchi lunghi, niente introduzioni.`;
  out.textContent = 'Ci penso…';
  try { await sample(prompt, { onText: ({ text }) => { out.textContent = text; } }); }
  catch (e) { out.textContent = e && e.code === 'rate_limited' ? 'Troppe richieste: riprova tra poco.' : 'Consiglio non disponibile adesso.'; }
};

/* ---------------- Diario ---------------- */
function renderDiario() {
  const all = allSessions(), today = dayStr();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const mins = days.map(minutesOn), mx = Math.max(10, ...mins);
  $('week').innerHTML = days.map((d, i) => `<div><span>${Math.round(mins[i]) || ''}</span><i style="height:${Math.round(mins[i] / mx * 100)}%"></i><span>${GIORNI[parseDay(d).getDay()].slice(0, 3)}</span></div>`).join('');
  const month = S.sess[monthKey(today)] || { voci: [], minuti: {} };
  const monthMin = Object.values(month.minuti || {}).reduce((a, b) => a + b, 0);
  const last10 = all.slice(0, 10), avg = last10.length ? last10.reduce((a, s) => a + s.acc, 0) / last10.length : null;
  $('diarioKpi').innerHTML = [[Math.round(monthMin), `minuti a ${MESI[new Date().getMonth()]}`], [(month.voci || []).length, 'prove registrate nel mese'], [pct(avg), 'note giuste, media ultime 10'], [streak(), 'giorni di fila']]
    .map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('sessTab').tBodies[0].innerHTML = all.slice(0, 40).map(s => `<tr><td>${esc(s.quando.replace('T', ' '))}</td><td>${esc(s.titolo)}</td><td>${esc(s.battute)}</td><td>${pct(s.acc)}</td><td>${pct(s.ritmo)}</td><td>${s.bpm ? esc(s.bpm) + ' bpm' : '–'}</td></tr>`).join('');
  $('archivio').textContent = (Store.mode === 'claude' ? 'I progressi sono salvati nel tuo archivio di claude.ai: Claude li può leggere per aggiornare la wiki.' : 'I progressi sono salvati su questo dispositivo.') + ' ' + $('status').textContent;
  $('diarioVuoto').textContent = all.length ? '' : 'Ancora nessuna prova: apri un brano o un esercizio, suona e registra. Il tempo passato nello studio si conta da solo.';
}

/* ---------------- Accordatore (solo dove il microfono è permesso) ---------------- */
let tunerStop = null;
$('tunerBtn').onclick = async () => {
  if (tunerStop) { tunerStop(); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
  catch { $('tunerNote').textContent = inClaude() ? 'Dentro claude.ai il microfono non è permesso: usa i suoni di riferimento qui sotto, oppure apri Corde fuori da claude.ai.' : 'Microfono non disponibile: controlla il permesso del browser.'; return; }
  const ctx = Audio.get(), an = ctx.createAnalyser(); an.fftSize = 4096; const src = ctx.createMediaStreamSource(stream); src.connect(an);
  const buf = new Float32Array(an.fftSize); let on = true;
  $('tuner').classList.remove('hide'); $('tunerBtn').textContent = 'Ferma l\'accordatore';
  tunerStop = () => { on = false; stream.getTracks().forEach(t => t.stop()); src.disconnect(); $('tuner').classList.add('hide'); $('tunerBtn').textContent = 'Accordatore col microfono'; tunerStop = null; };
  const loop = () => {
    if (!on) return;
    an.getFloatTimeDomainData(buf);
    const f = autoCorr(buf, ctx.sampleRate);
    if (f) {
      const m = 69 + 12 * Math.log2(f / 440), near = STRINGS.reduce((a, s) => Math.abs(s[2] - m) < Math.abs(a[2] - m) ? s : a);
      const cents = Math.round((m - near[2]) * 100);
      $('tNote').textContent = `${near[0]}ª ${near[1]} ${cents > 3 ? '↓ scendi' : cents < -3 ? '↑ sali' : '✓'}`;
      $('tBar').style.width = Math.max(2, Math.min(100, 50 + cents)) + '%';
      $('tBar').style.background = Math.abs(cents) <= 3 ? 'var(--ok)' : 'var(--brass)';
      $('tCents').textContent = `${f.toFixed(1)} Hz · ${cents > 0 ? '+' : ''}${cents} centesimi`;
    }
    requestAnimationFrame(loop);
  };
  loop();
};
function autoCorr(b, sr) {
  let rms = 0; for (const v of b) rms += v * v; rms = Math.sqrt(rms / b.length); if (rms < 0.01) return null;
  const n = b.length, minL = Math.floor(sr / 1000), maxL = Math.floor(sr / 70);
  let best = -1, bl = -1; const c = new Float32Array(maxL + 2);
  for (let l = minL; l <= maxL + 1; l++) { let s = 0; for (let i = 0; i < n - l; i++) s += b[i] * b[i + l]; c[l] = s; }
  for (let l = minL + 1; l <= maxL; l++) if (c[l] > c[l - 1] && c[l] >= c[l + 1] && c[l] > best) { best = c[l]; bl = l; }
  if (bl < 0) return null;
  const a = c[bl - 1], m = c[bl], z = c[bl + 1], sh = (a - z) / (2 * (a - 2 * m + z));
  return sr / (bl + (isFinite(sh) ? sh : 0));
}

/* ---------------- Lezione del metodo: scopo, mappa delle note, 4 passi che si spuntano da soli ---------------- */
const NOMI = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'Sib', 'Si'];
const Lezione = {
  attiva() { const it = Studio.item; return !!(it && it.categoria === 'metodo' && Studio.score); },
  target() { return Studio.item.bpmObiettivo || 60; },
  lento() { return Math.max(30, Math.round(this.target() * 0.7)); },
  passi() {
    const mic = !inClaude() && navigator.mediaDevices && navigator.mediaDevices.getUserMedia;
    return [
      { n: 1, tx: `Ascoltala lenta (${this.lento()} bpm) seguendo lo spartito, e guarda sulla mappa dove stanno le note.`, btn: 'Ascolta', go: () => { this.bpm(this.lento()); Studio.play(); } },
      { n: 2, tx: mic ? 'Suonala al tuo passo: l\'app aspetta ogni nota. Supera l\'80% di note giuste.' : 'Suonala al tuo passo, senza metronomo, finché non esce pulita.', btn: mic ? 'Al tuo passo' : 'Fatto', go: () => mic ? this.live('aspetta') : this.fatto(0) },
      { n: 3, tx: `Col metronomo, lenta (${this.lento()} bpm): 80% di note giuste a tempo.`, btn: mic ? 'Col metronomo' : 'Suono io', go: () => { this.bpm(this.lento()); mic ? this.live('tempo') : Studio.play(true); } },
      { n: 4, tx: `A velocità (${this.target()} bpm): 90% di note giuste. Così la lezione è superata.`, btn: mic ? 'A velocità' : 'Suono io', go: () => { this.bpm(this.target()); mic ? this.live('tempo') : Studio.play(true); } }];
  },
  bpm(v) { $('bpm').value = v; $('bpmLab').textContent = v; },
  live(m) { $('liveMode').value = m; Live.start(); },
  stato() { return (brano(Studio.id) || {}).lezione || {}; },
  mostra() {
    const card = $('lezCard'); if (!this.attiva()) { card.classList.add('hide'); return; }
    const it = Studio.item, sc = Studio.score, ns = sc.notes;
    card.classList.remove('hide');
    $('lezTitolo').textContent = `Lezione ${it.ordine || ''} · ${it.titolo.replace(/^.*?\d+\s*[-–·]\s*/, '')}`.replace('  ', ' ');
    // scopo: quello del metodo se c'è, altrimenti lo ricavo dallo spartito
    const lo = ns.reduce((a, b) => b.midi < a.midi ? b : a), hi = ns.reduce((a, b) => b.midi > a.midi ? b : a);
    const corde = [...new Set(ns.map(n => n.string).filter(Boolean))].sort(), tasti = ns.map(n => n.fret).filter(f => f >= 0), maxF = Math.max(0, ...tasti);
    const insieme = ns.some((n, i) => i && Math.abs(ns[i - 1].startQ - n.startQ) < 1e-6);
    const pc = ns.map(n => n.midi), passi = pc.slice(1).map((m, i) => Math.abs(m - pc[i])), scala = !insieme && passi.filter(d => d <= 2).length >= passi.length * 0.8;
    $('lezScopo').textContent = it.scopo || `${scala ? 'Una scala' : insieme ? 'Note singole e note insieme' : 'Una melodia'} in ${sc.beats}/${sc.beatType}: ${sc.measures.length} battute, da ${NOMI[lo.midi % 12]} a ${NOMI[hi.midi % 12]}, ${maxF <= 4 ? 'in prima posizione' : 'fino al ' + maxF + '° tasto'}, sulle corde ${corde.join(', ')}.`;
    const cons = (it.consigli && it.consigli.length) ? it.consigli : [
      maxF <= 4 ? 'Mano sinistra: un dito per tasto (indice al 1°, medio al 2°, anulare al 3°), il polpastrello appena dietro la barretta.' : 'Mano sinistra: sposta la mano intera quando cambi posizione, non allungare le dita.',
      insieme ? 'Mano destra: il pollice sui bassi, indice-medio-anulare sulle corde acute; le note insieme partono insieme.' : 'Mano destra: alterna indice e medio (i-m), mai lo stesso dito due volte di fila.',
      'Dì il nome di ogni nota mentre la suoni, le prime volte: così la leggi davvero invece di andare a memoria.'];
    $('lezConsigli').innerHTML = cons.map(c => `<li>${esc(c)}</li>`).join('');
    const dots = [], seen = new Set(); for (const n of ns) { if (!n.string || n.fret < 0) continue; const k = n.string + ':' + n.fret; if (!seen.has(k)) { seen.add(k); dots.push({ s: n.string, f: n.fret }); } }
    $('lezMappa').dataset.k = ''; $('lezMappa').innerHTML = `<div class="pcur">${diagramma({ nome: 'mappa', dots }, 1.2)}<span class="small mute">le note della lezione</span></div>`;
    this.disegna();
  },
  disegna() {
    const st = this.stato(), P = this.passi(), primo = P.find(p => !st[p.n]);
    $('lezPassi').innerHTML = P.map(p => `<li class="${st[p.n] ? 'fatto' : ''}"><span class="ck">${st[p.n] ? '✓' : p.n}</span><span class="tx">${esc(p.tx)}${st[p.n] ? ` <span class="small mute">(${esc(st[p.n].slice(8, 10) + '/' + st[p.n].slice(5, 7))})</span>` : ''}</span><button class="btn ${p === primo ? 'brass' : ''}" data-p="${p.n}">${esc(p.btn)}</button></li>`).join('');
    $('lezPassi').querySelectorAll('button').forEach(b => b.onclick = () => { Studio.active(); this.passi()[+b.dataset.p - 1].go(); });
    const fine = !primo; $('lezFine').classList.toggle('hide', !fine);
    if (fine) { const nx = this.prossima(); $('lezProssima').classList.toggle('hide', !nx); if (nx) $('lezProssima').href = '#brano-' + nx.id; }
  },
  prossima() {
    const it = Studio.item, M = S.brani.filter(b => b.categoria === 'metodo' && b.id !== Studio.id).sort((a, b) => (a.ordine || 999) - (b.ordine || 999));
    return M.find(b => (b.ordine || 999) > (it.ordine || 0) && b.stato !== 'imparato') || null;
  },
  async segna(n) {
    if (!this.attiva()) return; const id = Studio.id, old = (await Store.get('brani/' + id)) || {}, lez = { ...(old.lezione || {}) };
    let nuovo = false; for (let k = 1; k <= n; k++) if (!lez[k]) { lez[k] = dayStr(); nuovo = true; }
    if (!nuovo) return;
    const doc = { ...old, lezione: lez }; if (n >= 4) doc.stato = 'imparato'; else if (!doc.stato || doc.stato === 'da iniziare') doc.stato = 'in studio';
    await Store.set('brani/' + id, doc);
    const i = S.brani.findIndex(b => b.id === id); if (i >= 0) S.brani[i] = { ...S.brani[i], ...doc }; Studio.item = { ...Studio.item, ...doc };
    if (Studio.id === id) this.disegna();
    toast(n >= 4 ? 'Lezione superata! 🎉' : `Passo ${n} fatto.`);
  },
  ascoltato() { if (this.attiva() && !this.stato()[1]) this.segna(1); },
  async risultato(res) {
    if (!this.attiva() || Studio.range()) return; // vale il brano intero
    const s = res.summary, bpm = s.bpm || +$('bpm').value;
    if (s.live === 'aspetta') { if (s.acc >= 0.8) await this.segna(2); return; }
    if (s.acc >= 0.9 && bpm >= this.target() - 2) await this.segna(4);
    else if (s.acc >= 0.8 && bpm >= this.lento() - 2) await this.segna(3);
  },
  async fatto(bpm) { // autovalutazione (senza microfono)
    if (!this.attiva() || Studio.range()) return;
    if (!bpm) return this.segna(2);
    if (bpm >= this.target() - 2) return this.segna(4);
    if (bpm >= this.lento() - 2) return this.segna(3);
  }
};

/* ---------------- Spartiti dal repo GitHub privato ----------------
   index.json: [{id, titolo, autore, categoria: metodo|repertorio, ordine, bpm, file}]. Il token resta in localStorage, mai nei log. */
const Repo = {
  get() { try { return { nome: localStorage.getItem('corde-repo') || '', token: localStorage.getItem('corde-token') || '' }; } catch { return { nome: '', token: '' }; } },
  async fetch(cfg, path, binario) {
    const url = `https://api.github.com/repos/${cfg.nome.split('/').map(encodeURIComponent).join('/')}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' });
    if (r.status === 401) throw new Error('token non valido o scaduto');
    if (r.status === 404) throw new Error(path === 'index.json' ? 'repository o index.json non trovati (controlla il nome e che il token possa leggerlo)' : 'file non trovato: ' + path);
    if (!r.ok) throw new Error('GitHub ha risposto ' + r.status);
    return binario ? r.arrayBuffer() : r.text();
  },
  async sync(manuale) {
    const cfg = this.get(); if (!cfg.nome || !cfg.token) { if (manuale) $('repoStato').textContent = 'Inserisci repository e token.'; return; }
    if (!navigator.onLine) { $('repoStato').textContent = 'Sei offline: uso gli spartiti già scaricati.'; return; }
    $('repoStato').textContent = 'Aggiorno dal repo…';
    try {
      const idx = JSON.parse((await this.fetch(cfg, 'index.json')).replace(/^\uFEFF/, ''));
      if (!Array.isArray(idx)) throw new Error('index.json deve essere una lista');
      let n = 0; const err = [];
      for (const e of idx) {
        try {
          if (!e || !e.id || !e.file) throw new Error('voce senza id o file');
          const id = 'r-' + String(e.id).replace(/[^\w-]/g, '_');
          const buf = await this.fetch(cfg, e.file, true);
          const r = await readScoreFile(new File([buf], e.file.split('/').pop()));
          await saveScoreFile(id, r.kind, r.text);
          const old = (await Store.get('brani/' + id)) || {};
          const doc = { ...old, titolo: e.titolo || r.score.title || e.file, autore: e.autore || r.score.composer || '', categoria: e.categoria === 'metodo' ? 'metodo' : 'repertorio', ordine: e.ordine ?? null,
            stato: old.stato || 'da iniziare', bpmObiettivo: e.bpm || old.bpmObiettivo || Math.round(r.score.tempo) || 72, tipo: r.kind, aggiunto: old.aggiunto || dayStr(), battute: old.battute || null,
            note: r.score.notes.length, misure: r.score.measures.length, origine: 'repo', file: e.file, scopo: e.scopo || old.scopo || '', consigli: Array.isArray(e.consigli) ? e.consigli : (old.consigli || []), ...(e.capo != null ? { capo: +e.capo } : {}),
            genere: GENERI.includes(e.genere) ? e.genere : old.genere || null, livello: +(e.livello || e.difficolta) || old.livello || stimaLivello(r.score) };
          await Store.set('brani/' + id, doc); n++;
        } catch (x) { err.push(`${(e && (e.titolo || e.file)) || '?'}: ${x.message || x}`); }
      }
      localStorage.setItem('corde-repo-sync', String(Date.now()));
      await loadAll(); renderBrani();
      $('repoStato').textContent = `Aggiornati ${n} brani dal repo (${new Date().toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}).` + (err.length ? ' Non riusciti: ' + err.slice(0, 3).join('; ') + (err.length > 3 ? '…' : '') : '');
    } catch (x) { $('repoStato').textContent = 'Non riesco a leggere il repo: ' + (x.message || x) + '. Uso gli spartiti già scaricati.'; }
  },
  init() {
    const cfg = this.get(); $('repoNome').value = cfg.nome; $('repoToken').value = cfg.token ? '••••••••' : '';
    if (inClaude()) { $('repoCard').classList.add('hide'); return; } // qui dentro GitHub non è raggiungibile: i brani arrivano dal db
    $('repoSync').onclick = () => {
      const nome = $('repoNome').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, ''), tok = $('repoToken').value.trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(nome)) { $('repoStato').textContent = 'Il repository va scritto come proprietario/nome.'; return; }
      localStorage.setItem('corde-repo', nome); if (tok && !/^•+$/.test(tok)) localStorage.setItem('corde-token', tok);
      $('repoToken').value = this.get().token ? '••••••••' : ''; this.sync(true);
    };
    $('repoOblio').onclick = () => { localStorage.removeItem('corde-token'); $('repoToken').value = ''; $('repoStato').textContent = 'Token dimenticato su questo dispositivo. I brani già scaricati restano.'; };
    const last = +localStorage.getItem('corde-repo-sync') || 0;
    if (cfg.nome && cfg.token) { if (Date.now() - last > 6 * 3600e3) this.sync(false); else $('repoStato').textContent = `Ultimo aggiornamento: ${new Date(last).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}.`; }
  }
};

/* ---------------- Prove nell'archivio privato ----------------
   Alla fine di "Suona dal vivo" l'audio e i dati vanno da soli in prove/ del repository degli spartiti. Solo se l'interruttore è acceso
   e solo se GitHub conferma che il repository è PRIVATO. Senza rete la prova resta in coda sul dispositivo (al massimo 8). */
const Prove = {
  CODA: 'prove-coda/lista', MAX: 8, occupato: false,
  attivo() { try { return localStorage.getItem('corde-prove') === '1' && !inClaude(); } catch { return false; } },
  dice(t, avviso) { $('proveStato').textContent = t; $('proveLive').textContent = t; if (avviso) toast(t); },
  mostra() { const on = this.attivo(); $('proveOn').checked = on; $('proveLive').classList.toggle('hide', !on); if (on) $('proveLive').textContent = 'Le prove si salvano da sole nel tuo archivio privato.'; },
  b64(blob) { return new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1] || ''); f.onerror = () => rej(new Error('non riesco a leggere l\'audio')); f.readAsDataURL(blob); }); },
  api(cfg, path, opt) { return fetch(`https://api.github.com/repos/${cfg.nome.split('/').map(encodeURIComponent).join('/')}${path}`, { cache: 'no-store', ...opt, headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } }); },
  async privato(cfg) {
    const r = await this.api(cfg, '');
    if (r.status === 401) throw new Error('token non valido o scaduto');
    if (r.status === 404) throw new Error('repository non trovato con questo token');
    if (!r.ok) throw new Error('GitHub ha risposto ' + r.status);
    if ((await r.json()).private !== true) throw new Error('il repository non è privato: non salvo niente');
  },
  async metti(cfg, path, content, msg) {
    const r = await this.api(cfg, '/contents/' + path.split('/').map(encodeURIComponent).join('/'), { method: 'PUT', body: JSON.stringify({ message: msg, content }) });
    if (r.status === 403 || r.status === 404) throw new Error('il token può solo leggere: serve "Contents: Read and write"');
    if (r.status === 422) return; // c'è già: l'avevo mandata prima
    if (!r.ok) throw new Error('GitHub ha risposto ' + r.status);
  },
  valida(d) { return this.attivo() && d && d.info.modo !== 'tara' && d.info.attacchi.length > 0 && d.blob.size >= 20000; },
  nome(d) { return d.info.quando.slice(0, 19).replace(/[:T]/g, '-'); },
  est(b) { return b.type.includes('ogg') ? 'ogg' : b.type.includes('mp4') ? 'm4a' : 'webm'; },
  // la nota vocale viaggia nella stessa coda, col nome della prova a cui si riferisce
  async salvaNota(nome, blob) {
    try {
      const audio = await this.b64(blob), coda = (await Store.get(this.CODA)) || { l: [] };
      coda.l.push({ nome, nota: true, ext: this.est(blob), audio }); await Store.set(this.CODA, coda);
    } catch (e) { this.dice('Nota non salvata: ' + (e.message || e), true); return; }
    while (this.occupato) await new Promise(r => setTimeout(r, 500));
    this.manda();
  },
  async salva(d) {
    if (!this.valida(d)) return;
    try {
      const t = this.nome(d), ext = this.est(d.blob);
      const coda = (await Store.get(this.CODA)) || { l: [] };
      coda.l.push({ nome: t, ext, audio: await this.b64(d.blob), info: d.info }); while (coda.l.filter(x => !x.nota).length > this.MAX) coda.l.splice(coda.l.findIndex(x => !x.nota), 1);
      await Store.set(this.CODA, coda);
    } catch (e) { this.dice('Prova non salvata: ' + (e.message || e), true); return; }
    this.manda();
  },
  async manda() {
    if (!this.attivo() || this.occupato) return;
    const cfg = Repo.get(); if (!cfg.nome || !cfg.token) { this.dice('Per salvare le prove servono repository e token (pagina Brani).'); return; }
    let coda = (await Store.get(this.CODA)) || { l: [] }; if (!coda.l.length) return;
    if (!navigator.onLine) { this.dice(`Sei offline: ${coda.l.length} prove in attesa.`); return; }
    this.occupato = true; let n = 0, note = 0;
    try {
      this.dice('Salvo la prova…'); await this.privato(cfg);
      while (coda.l.length) {
        const p = coda.l[0], base = 'prove/' + p.nome.slice(0, 7) + '/' + p.nome;
        await this.metti(cfg, base + (p.nota ? '-nota.' : '.') + p.ext, p.audio, (p.nota ? 'Nota vocale ' : 'Prova ') + p.nome);
        if (p.nota) note++; else await this.metti(cfg, base + '.json', await this.b64(new Blob([JSON.stringify(p.info)])), 'Prova ' + p.nome + ' (dati)');
        coda = (await Store.get(this.CODA)) || { l: [] }; coda.l = coda.l.filter(x => x.nome !== p.nome || !!x.nota !== !!p.nota); await Store.set(this.CODA, coda); if (!p.nota) n++;
      }
      const cosa = [n && (n === 1 ? 'Prova' : n + ' prove'), note && (note === 1 ? 'nota vocale' : note + ' note vocali')].filter(Boolean).join(' e ');
      this.dice(`Nel tuo archivio privato: ${cosa.toLowerCase()}.`, true);
    } catch (e) { this.dice(`Prova in attesa: ${e.message || e}`, true); }
    this.occupato = false;
  },
  init() {
    if (inClaude()) return; this.mostra();
    $('proveOn').onchange = async () => {
      const on = $('proveOn').checked; try { localStorage.setItem('corde-prove', on ? '1' : '0'); } catch {}
      this.mostra(); if (!on) { this.dice('Salvataggio spento.'); return; }
      const cfg = Repo.get(); if (!cfg.nome || !cfg.token) { this.dice('Metti prima repository e token qui sopra.'); return; }
      try { await this.privato(cfg); this.dice('Acceso: il repository è privato.'); } catch (e) { this.dice('Attenzione: ' + (e.message || e)); return; }
      this.manda();
    };
    addEventListener('online', () => this.manda()); this.manda();
  }
};

/* ---------------- Nota vocale ----------------
   Finita una prova, Danilo racconta com'è andata. Si salva solo l'audio, accanto alla prova, nello stesso archivio privato: la trascrizione la fa Claude dopo. */
const Nota = {
  MAX: 180, nome: null, rec: null, giro: 0,
  offri(d) {
    if (!Prove.valida(d) || Live.on || !navigator.mediaDevices || !window.MediaRecorder) return;
    this.nome = Prove.nome(d); this.testo('Com\'è andata?', 'Raccontalo a voce: cosa è venuto bene, dove hai sbagliato, se hai finito il brano.', 'Racconta'); $('notaBox').classList.remove('hide');
  },
  testo(t, s, b) { $('notaTit').textContent = t; $('notaTxt').textContent = s; $('notaVai').textContent = b; $('notaNo').textContent = b === 'Salva' ? 'Annulla' : 'Non ora'; },
  chiudi() { this.giro++; clearInterval(this.orol); const r = this.rec; this.rec = null; if (r) { r.butta = true; try { r.stop(); } catch {} } $('notaBox').classList.add('hide'); $('notaVai').disabled = false; },
  async vai() {
    if (this.rec) { this.rec.stop(); return; }
    const giro = ++this.giro, nome = this.nome; let stream; $('notaVai').disabled = true;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch { $('notaVai').disabled = false; this.testo('Microfono non disponibile', 'Controlla il permesso del microfono e riprova.', 'Riprova'); return; }
    if (giro !== this.giro) { stream.getTracks().forEach(t => t.stop()); return; }
    const pezzi = [], rec = this.rec = new MediaRecorder(stream, { audioBitsPerSecond: 32000 }), t0 = Date.now();
    rec.ondataavailable = e => { if (e.data && e.data.size) pezzi.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach(t => t.stop()); if (rec.butta) return;
      this.rec = null; const blob = new Blob(pezzi, { type: rec.mimeType || 'audio/webm' }); this.chiudi();
      if (Date.now() - t0 < 1000) { toast('Troppo corta, non l\'ho salvata.'); return; }
      Prove.salvaNota(nome, blob);
    };
    const ora = () => { const s = (Date.now() - t0) / 1000 | 0; this.testo(`Ti ascolto… ${s / 60 | 0}:${String(s % 60).padStart(2, '0')}`, 'Parla normalmente. Quando hai finito, tocca Salva.', 'Salva'); if (s >= this.MAX && rec.state !== 'inactive') rec.stop(); };
    rec.start(1000); $('notaVai').disabled = false; ora(); this.orol = setInterval(ora, 500);
  }
};
$('notaVai').onclick = () => Nota.vai();
$('notaNo').onclick = () => Nota.chiudi();

/* ---------------- Libreria di studi liberi (Mutopia) ---------------- */
const Lib = {
  idx: null,
  async carica() { if (!this.idx) { const r = await fetch('libreria/indice.json'); if (!r.ok) throw new Error('libreria non raggiungibile'); this.idx = await r.json(); } return this.idx; },
  // la prima volta scarica lo spartito e lo mette nell'archivio: da lì in poi è un brano come gli altri
  async prendi(id) {
    if (brano(id) && await loadScoreFile(id)) return;
    const e = (await this.carica()).find(x => x.id === id); if (!e) throw new Error('brano non trovato nella libreria');
    const r = await fetch('libreria/' + e.file); if (!r.ok) throw new Error('spartito non raggiungibile'); const t = await r.text(), sc = C.parseMusicXML(t);
    await saveScoreFile(id, 'musicxml', t);
    const doc = { titolo: e.titolo, autore: e.autore, categoria: 'libreria', ordine: null, stato: 'da iniziare', bpm: null, bpmObiettivo: e.tempo + 20, tipo: 'musicxml', aggiunto: dayStr(), battute: null, note: sc.notes.length, misure: sc.measures.length, origine: 'libreria', capo: 0 };
    await Store.set('brani/' + id, doc); S.brani.push({ id, ...doc });
  }
};

/* ---------------- "Cosa vuoi suonare?": a voce o scritto, e parte ---------------- */
const Suona = {
  rec: null, giro: 0,
  UNITA: ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici', 'tredici', 'quattordici', 'quindici', 'sedici', 'diciassette', 'diciotto', 'diciannove'],
  DECINE: { venti: 20, trenta: 30, quaranta: 40, cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90, cento: 100 },
  VIA: new Set('voglio vorrei suonare suona suono suoniamo fammi fare facciamo metti apri parti parte partire cerca trova adesso ora per favore il lo la le gli i un uno una di del della dei da a al in con e che mi me brano pezzo canzone numero n no op opera the'.split(' ')),
  numero(w) { const u = this.UNITA.indexOf(w); if (u >= 0) return u; for (const [d, v] of Object.entries(this.DECINE)) { if (w === d) return v; const rad = d.slice(0, -1); if (w.startsWith(rad)) { const z = this.UNITA.indexOf(w.slice(w.startsWith(d) ? d.length : rad.length).replace(/^tré$/, 'tre')); if (z > 0 && z < 10) return v + z; } } return null; },
  parole(t) { return t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean); },
  chiavi(t) {
    // "p i m a" detto a lettere diventa una parola sola; in una scala "mi" e "la" sono note, non parole da buttare
    t = this.parole(t).join(' ').replace(/^.*?\b(?=scala\b)/, '').replace(/\b[pima](?: [pima]){2,}\b/g, m => m.replace(/ /g, '')); const scala = /\b(scala|maggiore|minore)\b/.test(t);
    return this.parole(t).filter(w => w !== 'uno' || /numero uno|n uno|op/.test(t)).map(w => { const n = this.numero(w); return n == null ? w : String(n); }).filter(w => !this.VIA.has(w) || (scala && (w === 'mi' || w === 'la'))); },
  lev(a, b) { let p = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = q; } return p[b.length]; },
  simile(a, b) { if (a === b) return 1; if (/^\d+$/.test(a) || /^\d+$/.test(b)) return 0; if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return .88; const l = Math.min(a.length, b.length), d = l >= 4 ? this.lev(a, b) : 9; return d === 1 ? .82 : d === 2 && l >= 7 ? .72 : 0; },
  async tutti() {
    const l = [...S.pd.map(e => ({ id: e.id, titolo: e.titolo, sotto: e.autore, extra: /Romance/.test(e.titolo) ? 'romanza anonimo spagnolo' : /Elisa/.test(e.titolo) ? 'fur elise beethoven' : e.autore, peso: .04 })),
      ...S.brani.filter(b => !/^(es|pd|lib)-/.test(b.id)).map(b => ({ id: b.id, titolo: b.titolo, sotto: b.autore || '', extra: b.autore || '', peso: .05 })),
      ...S.es.map(e => ({ id: e.id, titolo: e.titolo, sotto: 'Esercizio · livello ' + e.livello, extra: 'esercizio tecnica', liv: e.livello, peso: .03 }))];
    try { (await Lib.carica()).forEach(e => l.push({ id: e.id, titolo: e.titolo, sotto: `${e.autore} · livello ${e.livello}`, extra: e.autore + (e.arp ? ' arpeggio' : ''), liv: e.livello, peso: 0 })); } catch {}
    return l;
  },
  async cerca(testo) {
    const grezze = this.parole(testo), ha = (...p) => p.some(x => grezze.includes(x)), L = await this.tutti(), q = this.chiavi(testo);
    const mai = x => !(brano(x.id) || {}).ultima, caso = l => l.length ? [l[Math.random() * l.length | 0]] : [];
    if (ha('ultimo', 'ultima', 'continua', 'riprendi', 'nuovo') && q.filter(w => !/^(ultim|continu|riprend|nuov|volt)/.test(w)).length === 0 && !/qualcosa/.test(testo)) { const u = allSessions()[0], x = u && L.find(z => z.id === u.brano); if (x) return { sicuro: true, l: [x] }; }
    if (ha('qualcosa', 'sorprendimi', 'caso', 'facile', 'facili')) { const l = L.filter(x => x.id.startsWith('lib-') && x.liv <= (ha('facile', 'facili') ? 1 : 2)); return { sicuro: true, l: caso(l.filter(mai).length ? l.filter(mai) : l) }; }
    if (q.length && q.every(w => /^(eserciz|tecnic|riscaldament)/.test(w))) { const l = S.es.map(e => ({ e, u: (brano(e.id) || {}).ultima || '0000' })).sort((a, b) => a.u.localeCompare(b.u) || a.e.livello - b.e.livello); return { sicuro: true, l: [L.find(x => x.id === l[0].e.id)] }; }
    if (!q.length) return { sicuro: false, l: [] };
    const P = L.map(x => {
      const t = this.chiavi(x.titolo.replace(/\(.*?\)/g, ' ')), ex = this.chiavi(x.extra || ''), usate = new Set(); let s = 0;
      for (const w of q) { let b = 0, k = -1; t.forEach((z, i) => { if (usate.has(i)) return; const v = this.simile(w, z); if (v > b) { b = v; k = i; } }); if (b) usate.add(k); else b = .7 * Math.max(0, ...ex.map(z => this.simile(w, z))); s += b; }
      return { ...x, v: s / q.length * .8 + usate.size / Math.max(1, t.length) * .2 + (x.peso || 0) };
    }).filter(x => x.v >= .5).sort((a, b) => b.v - a.v);
    if (!P.length) return { sicuro: false, l: [] };
    return { sicuro: P[0].v >= (P[1] ? .78 : .62) && (!P[1] || P[0].v - P[1].v >= (P[0].v >= 1 ? .04 : .07)), l: P.filter(x => x.v >= P[0].v - .2).slice(0, 5) };
  },
  dice(t) { $('suonaDice').textContent = t; },
  async chiedi(testo) {
    testo = testo.trim(); if (!testo) return; $('suonaTesto').value = testo; $('suonaLista').innerHTML = ''; this.dice('Cerco…');
    const r = await this.cerca(testo);
    if (r.sicuro && r.l[0]) { this.vai(r.l[0], true); return; }
    if (!r.l.length) { this.dice(`Non ho trovato «${testo}».`); this.bottoni([], testo); return; }
    this.dice('Quale di questi?'); this.bottoni(r.l, testo);
  },
  bottoni(l, testo) {
    const puo = Prove.attivo() && Repo.get().token;
    $('suonaLista').innerHTML = l.map(x => `<button class="btn voce" data-id="${esc(x.id)}"><span>${esc(x.titolo)}</span><span class="small mute">${esc(x.sotto)}</span></button>`).join('') + (puo ? `<button class="btn" id="suonaManca">Non c'è: chiedi a Claude di trovarlo</button>` : '');
    $('suonaLista').querySelectorAll('[data-id]').forEach((b, i) => b.onclick = () => this.vai(l[i], true));
    if (puo) $('suonaManca').onclick = () => this.manca(testo);
  },
  async manca(testo) {
    const cfg = Repo.get(), t = new Date().toISOString(); $('suonaLista').innerHTML = '';
    try { await Prove.privato(cfg); await Prove.metti(cfg, `richieste/${t.slice(0, 19).replace(/[:T]/g, '-')}.json`, await Prove.b64(new Blob([JSON.stringify({ quando: t, testo })])), 'Richiesta spartito'); this.dice(`Segnato: «${testo}». Lo cerca Claude.`); }
    catch (e) { this.dice('Non riesco a segnarlo: ' + (e.message || e)); }
  },
  async vai(x, parti) {
    const giro = ++this.giro; this.ferma(); $('suonaLista').innerHTML = ''; this.dice('Apro ' + (x.titolo || 'lo spartito') + '…');
    try { if (Live.on) Live.stop(true); if (x.id.startsWith('lib-')) await Lib.prendi(x.id); } catch (e) { this.dice('Non riesco ad aprirlo: ' + (e.message || e)); return; }
    if (giro !== this.giro) return;
    Studio.preset = null; location.hash = '#brano-' + x.id; this.dice('');
    if (!parti || inClaude()) return;
    // aspetto che lo spartito sia disegnato, poi si parte: il cursore segue te
    for (let i = 0; i < 100; i++) { await new Promise(r => setTimeout(r, 150)); if (giro !== this.giro || location.hash !== '#brano-' + x.id) return; if (Studio.id === x.id && Studio.score && !$('score').querySelector('.msg') && $('score').children.length) break; if (i === 99) return; }
    await new Promise(r => setTimeout(r, 400)); if (giro !== this.giro || Live.on || location.hash !== '#brano-' + x.id) return;
    $('liveMode').value = 'aspetta'; Live.start();
  },
  ferma() { const r = this.rec; this.rec = null; if (r) { try { r.abort(); } catch {} } $('suonaMic').textContent = 'Dimmelo a voce'; $('suonaMic').classList.remove('on'); },
  ascolta() {
    if (this.rec) { this.ferma(); this.dice(''); return; }
    const R = window.SpeechRecognition || window.webkitSpeechRecognition; $('suonaLista').innerHTML = '';
    if (!R) { this.dice('Questo browser non capisce la voce: scrivilo qui sotto.'); $('suonaTesto').focus(); return; }
    Audio.stop && Audio.stop(); const r = this.rec = new R(); r.lang = 'it-IT'; r.interimResults = true; r.maxAlternatives = 3; let fin = null, alt = [];
    r.onresult = e => { const z = e.results[e.results.length - 1]; $('suonaTesto').value = z[0].transcript; if (z.isFinal) { fin = z[0].transcript; alt = Array.from(z, a => a.transcript); } };
    r.onerror = e => { if (this.rec !== r) return; this.dice(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Il microfono non è permesso: controlla il browser, oppure scrivi.' : e.error === 'network' ? 'Per capire la voce serve la rete: scrivilo qui sotto.' : 'Non ho sentito: riprova o scrivi.'); fin = null; };
    // si cerca solo a microfono liberato, così l'ascolto della chitarra lo trova pronto
    r.onend = async () => { if (this.rec !== r) return; this.ferma(); if (!fin) { if (!$('suonaDice').textContent.startsWith('Non ') && !/permesso|rete/.test($('suonaDice').textContent)) this.dice('Non ho sentito: riprova o scrivi.'); return; } for (const t of alt) { const c = await this.cerca(t); if (c.sicuro) { this.chiedi(t); return; } } this.chiedi(fin); };
    $('suonaMic').textContent = 'Ti ascolto…'; $('suonaMic').classList.add('on'); this.dice('Di\' il titolo, l\'autore o «qualcosa di facile».'); try { r.start(); } catch { this.ferma(); }
  }
};
$('suonaMic').onclick = () => Suona.ascolta();
$('suonaForm').onsubmit = e => { e.preventDefault(); $('suonaTesto').blur(); Suona.ferma(); Suona.chiedi($('suonaTesto').value); };
document.querySelectorAll('[data-chiedi]').forEach(b => b.onclick = () => Suona.chiedi(b.dataset.chiedi));

/* ---------------- Avvio ---------------- */
function statusText() { return Store.mode === 'claude' ? 'Archivio: claude.ai' : 'Archivio: questo dispositivo'; }
(async () => {
  route();
  await Store.init();
  try { await loadAll(); setStatus(statusText()); }
  catch (e) { setStatus('Archivio non raggiungibile'); S.loaded = true; }
  if (!inClaude()) $('recHint').textContent = 'Appoggia il telefono vicino alla chitarra e tocca Registra.';
  else { $('recLive').classList.add('hide'); $('liveBox').classList.add('hide'); $('liveBtn').classList.add('hide'); $('liveMode').classList.add('hide'); $('recSteps').classList.remove('hide'); $('loadAudioLab').classList.add('main'); $('recHint').textContent = 'In claude.ai il microfono è bloccato, quindi si registra col telefono.'; }
  Giuliani.carica().then(() => { if (/^#(oggi|esercizi)?$|^#esercizi/.test(location.hash || '#')) route(); }).catch(() => {});
  route();
  try { Repo.init(); } catch (e) { console.warn('repo', e.message); }
  try { Prove.init(); } catch (e) { console.warn('prove', e.message); }
  if ('serviceWorker' in navigator && !inClaude() && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') Studio.savePractice(); else if (Live.on) Live.wakeOn(); });
window.__Live = Live; window.__Audio = Audio; window.__Lezione = Lezione; window.__Studio = Studio; window.__Prove = Prove; window.__Nota = Nota; window.__Suona = Suona; window.__Lib = Lib; window.__Catalogo = Catalogo; window.__Giuliani = Giuliani; window.__statoDi = statoDi;
}
