/* Corde — motore: lettura spartiti, sintesi, analisi dell'esecuzione.
   Funzioni pure: girano nel browser e in Node (per i collaudi). */
(function (root) {
'use strict';

const TUNING = [64, 59, 55, 50, 45, 40]; // corde 1..6 (Mi cantino .. Mi basso)
const NOTE_IT = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const noteName = m => NOTE_IT[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

/* ---------- MusicXML ---------- */
function elems(el) { const o = []; for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) o.push(c); return o; }
function kids(el, name) { return elems(el).filter(c => c.localName === name); }
function kid(el, name) { for (const c of elems(el)) if (c.localName === name) return c; return null; }
function txt(el, name, d) { const k = el && kid(el, name); return k ? k.textContent.trim() : d; }

function parseMusicXML(xml, DOMParserImpl) {
  const P = DOMParserImpl || root.DOMParser;
  const doc = new P().parseFromString(xml, 'application/xml');
  const score = doc.documentElement;
  if (!score || !/score-partwise/.test(score.localName)) throw new Error('Non è un file MusicXML partwise');
  const ident = kid(score, 'identification');
  let composer = '';
  if (ident) for (const c of kids(ident, 'creator')) if ((c.getAttribute('type') || '') === 'composer') composer = c.textContent.trim();
  const work = kid(score, 'work');
  const title = (work && txt(work, 'work-title', '')) || txt(score, 'movement-title', '') || '';
  const parts = kids(score, 'part');
  if (!parts.length) throw new Error('Spartito senza parti');
  // scegli la parte: la prima che si chiama chitarra/guitar, altrimenti la prima
  const plist = kid(score, 'part-list');
  let pid = parts[0].getAttribute('id');
  if (plist) for (const sp of kids(plist, 'score-part')) {
    if (/guit|chitar/i.test(txt(sp, 'part-name', ''))) { pid = sp.getAttribute('id'); break; }
  }
  const part = parts.find(p => p.getAttribute('id') === pid) || parts[0];

  let div = 1, tempo = 0, beats = 4, beatType = 4, transpose = 0, tabStaff = null;
  const measures = [], notes = [];
  let posQ = 0;
  const lastByKey = {}; // per legature di valore
  const mlist = kids(part, 'measure');
  mlist.forEach((m, mi) => {
    const mStart = posQ;
    let cur = 0, maxCur = 0, lastOnset = 0;
    const info = { index: mi, number: m.getAttribute('number') || String(mi + 1), startQ: mStart, repStart: false, repEnd: 0, ending: null, endingType: null };
    for (const el of elems(m)) {
      const n = el.localName;
      if (n === 'attributes') {
        div = +txt(el, 'divisions', div) || div;
        const t = kid(el, 'time');
        if (t) { beats = +txt(t, 'beats', beats) || beats; beatType = +txt(t, 'beat-type', beatType) || beatType; }
        for (const cl of kids(el, 'clef')) if (txt(cl, 'sign', '') === 'TAB') tabStaff = cl.getAttribute('number') || '1';
        const tr = kid(el, 'transpose');
        if (tr) transpose = (+txt(tr, 'chromatic', 0) || 0) + 12 * (+txt(tr, 'octave-change', 0) || 0);
      } else if (n === 'sound' && el.getAttribute('tempo')) {
        if (!tempo) tempo = +el.getAttribute('tempo');
      } else if (n === 'direction') {
        const s = kid(el, 'sound');
        if (s && s.getAttribute('tempo') && !tempo) tempo = +s.getAttribute('tempo');
        const dt = kid(el, 'direction-type'), met = dt && kid(dt, 'metronome');
        if (met && !tempo) { const pm = +txt(met, 'per-minute', 0); const bu = txt(met, 'beat-unit', 'quarter'); const f = { half: 2, quarter: 1, eighth: .5 }[bu] || 1; if (pm) tempo = pm * f * (kid(met, 'beat-unit-dot') ? 1.5 : 1); }
      } else if (n === 'backup') { cur -= (+txt(el, 'duration', 0)) / div; }
      else if (n === 'forward') { cur += (+txt(el, 'duration', 0)) / div; maxCur = Math.max(maxCur, cur); }
      else if (n === 'barline') {
        const rep = kid(el, 'repeat');
        if (rep) { if (rep.getAttribute('direction') === 'forward') info.repStart = true; else info.repEnd = +(rep.getAttribute('times') || 2); }
        const end = kid(el, 'ending');
        if (end) { info.ending = (end.getAttribute('number') || '1').split(/[ ,]+/).map(Number); if (!info.endingType || end.getAttribute('type') === 'start') info.endingType = end.getAttribute('type'); }
      } else if (n === 'note') {
        if (kid(el, 'grace')) continue;
        if (tabStaff && txt(el, 'staff', '1') === tabStaff) continue; // la tablatura ripete le stesse note
        const isChord = !!kid(el, 'chord');
        const dur = (+txt(el, 'duration', 0)) / div;
        const onset = isChord ? lastOnset : cur;
        if (!isChord) { lastOnset = cur; cur += dur; maxCur = Math.max(maxCur, cur); }
        const pitch = kid(el, 'pitch');
        if (!pitch || kid(el, 'rest')) continue;
        const midi = 12 * ((+txt(pitch, 'octave', 4)) + 1) + STEP[txt(pitch, 'step', 'C')] + (+txt(pitch, 'alter', 0) || 0);
        const ties = kids(el, 'tie').map(t => t.getAttribute('type'));
        const notations = kid(el, 'notations');
        const tech = notations && kid(notations, 'technical');
        const voice = txt(el, 'voice', '1');
        const key = midi + '|' + voice;
        if (ties.includes('stop') && lastByKey[key] && Math.abs(lastByKey[key].startQ + lastByKey[key].durQ - (mStart + onset)) < 1e-3) {
          lastByKey[key].durQ += dur; // prolunga la nota legata
          if (!ties.includes('start')) delete lastByKey[key];
          continue;
        }
        const note = {
          id: notes.length, midiW: Math.round(midi), startQ: mStart + onset, durQ: dur, measure: mi, inMeasureQ: onset, voice,
          string: tech ? +txt(tech, 'string', 0) || 0 : 0, fret: tech && kid(tech, 'fret') ? +txt(tech, 'fret', 0) : -1,
          finger: tech ? txt(tech, 'fingering', '') : ''
        };
        notes.push(note);
        if (ties.includes('start')) lastByKey[key] = note;
      }
    }
    let len = maxCur;
    const nominal = beats * 4 / beatType;
    if (len < 1e-6) len = nominal;
    info.lenQ = len; info.implicit = m.getAttribute('implicit') === 'yes';
    measures.push(info);
    posQ += len;
  });
  notes.forEach(n => { n.midi = n.midiW + transpose; });
  notes.sort((a, b) => a.startQ - b.startQ || a.midi - b.midi);
  notes.forEach((n, i) => n.id = i);
  return { title, composer, tempo: tempo || 0, beats, beatType, measures, notes, totalQ: posQ, transpose, kind: 'musicxml' };
}

/* Ritornelli: restituisce l'ordine delle battute da suonare. */
function playOrder(measures) {
  const order = [];
  let i = 0, start = 0, pass = 1, guard = 0;
  const done = new Set();
  while (i < measures.length && guard++ < 10000) {
    const m = measures[i];
    if (m.repStart && pass === 1) start = i;
    if (m.ending && !m.ending.includes(pass)) { // salta il finale di volta che non tocca
      let j = i; while (j < measures.length && measures[j].ending && !measures[j].ending.includes(pass)) j++;
      i = j; continue;
    }
    order.push(i);
    if (m.repEnd && !done.has(i) && pass < m.repEnd) { pass++; i = start; continue; }
    if (m.repEnd) { done.add(i); pass = 1; start = i + 1; }
    i++;
  }
  return order;
}

/* Spartito "suonato": note con tempo in quarti dopo l'espansione dei ritornelli. */
function expand(score, withRepeats, range) {
  let order = withRepeats ? playOrder(score.measures) : score.measures.map((_, i) => i);
  if (range) order = order.filter(i => i >= range[0] && i <= range[1]);
  if (range && withRepeats) { // nel tratto scelto, una volta sola
    const seen = new Set(); order = order.filter(i => !seen.has(i) && seen.add(i));
  }
  const byM = {}; score.notes.forEach(n => (byM[n.measure] = byM[n.measure] || []).push(n));
  const out = [], mstarts = [];
  let q = 0;
  order.forEach((mi, k) => {
    const m = score.measures[mi];
    mstarts.push({ measure: mi, startQ: q, lenQ: m.lenQ, k });
    for (const n of byM[mi] || []) out.push({ ...n, ref: n.id, startQ: q + n.inMeasureQ, k });
    q += m.lenQ;
  });
  out.sort((a, b) => a.startQ - b.startQ || a.midi - b.midi);
  return { notes: out, measures: mstarts, totalQ: q };
}

/* ---------- MXL (zip) ---------- */
async function unzipFirstXML(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  const files = {};
  let p = 0;
  while (p + 30 < u8.length && dv.getUint32(p, true) === 0x04034b50) {
    const flags = dv.getUint16(p + 6, true), method = dv.getUint16(p + 8, true);
    let csize = dv.getUint32(p + 18, true);
    const nlen = dv.getUint16(p + 26, true), xlen = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(u8.subarray(p + 30, p + 30 + nlen));
    const dataStart = p + 30 + nlen + xlen;
    if (flags & 8 && csize === 0) { // dimensione nel descrittore: cerca la directory centrale
      csize = centralSize(u8, dv, name);
    }
    files[name] = { method, data: u8.subarray(dataStart, dataStart + csize) };
    p = dataStart + csize;
    if (flags & 8) { if (dv.getUint32(p, true) === 0x08074b50) p += 16; else p += 12; }
  }
  const inflate = async f => {
    if (f.method === 0) return new TextDecoder().decode(f.data);
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([f.data]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  };
  let rootName = null;
  if (files['META-INF/container.xml']) {
    const c = await inflate(files['META-INF/container.xml']);
    const mm = c.match(/full-path="([^"]+)"/); if (mm) rootName = mm[1];
  }
  if (!rootName) rootName = Object.keys(files).find(n => /\.(xml|musicxml)$/i.test(n) && !/^META-INF/.test(n));
  if (!rootName || !files[rootName]) throw new Error('Nel file .mxl non trovo lo spartito');
  return inflate(files[rootName]);
}
function centralSize(u8, dv, name) {
  for (let p = u8.length - 22; p >= 0; p--) if (dv.getUint32(p, true) === 0x06054b50) {
    let q = dv.getUint32(p + 16, true);
    while (dv.getUint32(q, true) === 0x02014b50) {
      const nlen = dv.getUint16(q + 28, true), xlen = dv.getUint16(q + 30, true), clen = dv.getUint16(q + 32, true);
      const n = new TextDecoder().decode(u8.subarray(q + 46, q + 46 + nlen));
      if (n === name) return dv.getUint32(q + 20, true);
      q += 46 + nlen + xlen + clen;
    }
    break;
  }
  return 0;
}

/* ---------- MIDI ---------- */
function parseMIDI(buf) {
  const dv = new DataView(buf); let p = 0;
  const str = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint8(p + i)); return s; };
  if (str(4) !== 'MThd') throw new Error('Non è un file MIDI');
  const ntr = dv.getUint16(p + 10), tpq = dv.getUint16(p + 12); p += 8 + dv.getUint32(p + 4);
  const evs = []; let beats = 4, beatType = 4;
  const tempos = [];
  for (let t = 0; t < ntr && p < buf.byteLength; t++) {
    if (str(4) !== 'MTrk') break;
    const end = p + 8 + dv.getUint32(p + 4); p += 8;
    let tick = 0, run = 0; const on = {};
    const vlq = () => { let v = 0, b; do { b = dv.getUint8(p++); v = (v << 7) | (b & 127); } while (b & 128); return v; };
    while (p < end) {
      tick += vlq();
      let st = dv.getUint8(p);
      if (st & 128) p++; else st = run;
      if (st === 0xff) { const ty = dv.getUint8(p++), len = vlq();
        if (ty === 0x51) tempos.push({ tick, us: (dv.getUint8(p) << 16) | (dv.getUint8(p + 1) << 8) | dv.getUint8(p + 2) });
        if (ty === 0x58) { beats = dv.getUint8(p); beatType = 1 << dv.getUint8(p + 1); }
        p += len; continue; }
      if (st === 0xf0 || st === 0xf7) { p += vlq(); continue; }
      run = st; const ty = st & 0xf0, ch = st & 15;
      const a = dv.getUint8(p++), b = (ty === 0xc0 || ty === 0xd0) ? 0 : dv.getUint8(p++);
      if (ch === 9) continue;
      if (ty === 0x90 && b > 0) { (on[a] = on[a] || []).push(tick); }
      else if (ty === 0x80 || (ty === 0x90 && b === 0)) { const s = on[a] && on[a].shift(); if (s !== undefined) evs.push({ midi: a, s, e: tick }); }
    }
    p = end;
  }
  evs.sort((x, y) => x.s - y.s || x.midi - y.midi);
  const tempo = tempos.length ? Math.round(60e6 / tempos[0].us) : 0;
  const mq = beats * 4 / beatType;
  const notes = evs.map((e, i) => {
    const startQ = e.s / tpq, durQ = Math.max(1 / 8, (e.e - e.s) / tpq), measure = Math.floor(startQ / mq + 1e-6);
    return { id: i, midi: e.midi, midiW: e.midi, startQ, durQ, measure, inMeasureQ: startQ - measure * mq, voice: '1', string: 0, fret: -1, finger: '' };
  });
  const totalQ = notes.length ? Math.max(...notes.map(n => n.startQ + n.durQ)) : mq;
  const nm = Math.ceil(totalQ / mq - 1e-6);
  const measures = Array.from({ length: nm }, (_, i) => ({ index: i, number: String(i + 1), startQ: i * mq, lenQ: mq }));
  return { title: '', composer: '', tempo, beats, beatType, measures, notes, totalQ: nm * mq, transpose: 0, kind: 'midi' };
}

/* ---------- Diteggiatura (corda/tasto) per le note che non la hanno ---------- */
function assignFrets(notes) {
  const groups = [];
  notes.forEach(n => { const g = groups[groups.length - 1]; if (g && Math.abs(g.t - n.startQ) < 1e-4) g.n.push(n); else groups.push({ t: n.startQ, n: [n] }); });
  let hand = 2;
  for (const g of groups) {
    const opts = g.n.map(n => {
      if (n.string && n.fret >= 0) return [{ s: n.string, f: n.fret }];
      const o = [];
      for (let s = 1; s <= 6; s++) { const f = n.midi - TUNING[s - 1]; if (f >= 0 && f <= 15) o.push({ s, f }); }
      return o.length ? o : [{ s: 0, f: -1 }];
    });
    let best = null, bestC = 1e9;
    const pick = [];
    const rec = (i, used) => {
      if (i === opts.length) {
        const fr = pick.filter(p => p.f > 0).map(p => p.f);
        const lo = fr.length ? Math.min(...fr) : hand, hi = fr.length ? Math.max(...fr) : hand;
        const span = hi - lo;
        const c = (span > 4 ? 20 : span) + Math.abs(lo - hand) * 0.6 + fr.reduce((a, f) => a + f * 0.08, 0);
        if (c < bestC) { bestC = c; best = pick.slice(); }
        return;
      }
      for (const o of opts[i]) { if (o.s && used & (1 << o.s)) continue; pick.push(o); rec(i + 1, o.s ? used | (1 << o.s) : used); pick.pop(); }
    };
    rec(0, 0);
    if (!best) best = opts.map(o => o[0]);
    g.n.forEach((n, i) => { n.string = best[i].s; n.fret = best[i].f; });
    const fr = best.filter(p => p.f > 0).map(p => p.f);
    if (fr.length) hand = Math.min(...fr);
  }
  return notes;
}

/* ---------- Sintesi: corda pizzicata (Karplus-Strong) ---------- */
function pluck(out, sr, midi, t0, dur, vel, opts) {
  opts = opts || {};
  const f = mtof(midi), N = Math.max(2, Math.round(sr / f));
  const start = Math.floor(t0 * sr);
  const ring = Math.min(out.length - start, Math.floor((dur + (opts.tail == null ? 0.6 : opts.tail)) * sr));
  if (ring <= 0 || start < 0) return;
  const buf = new Float32Array(N);
  let seed = (midi * 9301 + start * 49297) % 233280;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280 - 0.5;
  // eccitazione addolcita (pizzico col polpastrello)
  for (let i = 0; i < N; i++) buf[i] = rnd();
  for (let k = 0; k < (opts.soft == null ? 2 : opts.soft); k++) for (let i = 1; i < N; i++) buf[i] = 0.5 * (buf[i] + buf[i - 1]);
  let mean = 0; for (let i = 0; i < N; i++) mean += buf[i]; mean /= N; for (let i = 0; i < N; i++) buf[i] -= mean;
  const decay = opts.decay || (0.996 - Math.max(0, midi - 40) * 0.00004);
  const release = Math.floor(dur * sr);
  let idx = 0, prev = 0;
  for (let i = 0; i < ring; i++) {
    const cur = buf[idx];
    let d = i > release ? 0.97 : decay;
    buf[idx] = d * 0.5 * (cur + prev);
    prev = cur;
    out[start + i] += cur * vel;
    idx = (idx + 1) % N;
  }
}
function renderNotes(events, sr, totalSec, opts) {
  const out = new Float32Array(Math.ceil((totalSec + 1.5) * sr));
  for (const e of events) pluck(out, sr, e.midi, e.t, e.d, e.v == null ? 0.5 : e.v, opts);
  let mx = 0; for (let i = 0; i < out.length; i++) mx = Math.max(mx, Math.abs(out[i]));
  if (mx > 0.95) for (let i = 0; i < out.length; i++) out[i] *= 0.95 / mx;
  return out;
}
function click(out, sr, t, strong) {
  const s = Math.floor(t * sr), n = Math.floor(0.03 * sr), f = strong ? 1800 : 1200;
  for (let i = 0; i < n && s + i < out.length; i++) out[s + i] += Math.sin(2 * Math.PI * f * i / sr) * Math.exp(-i / (0.006 * sr)) * 0.35;
}
/* tempo: quarti al minuto. Restituisce eventi in secondi. */
function toEvents(played, bpm, shift) {
  const spq = 60 / bpm;
  return played.notes.map(n => ({ midi: n.midi + (shift || 0), t: n.startQ * spq, d: n.durQ * spq, v: 0.5, n }));
}

/* ---------- Analisi ---------- */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
const SR = 22050, HOP = 512, WIN = 4096, LO = 38, HI = 100;
/* Spettrogramma in semitoni (LO..HI) + spettro fine per la verifica delle note. */
function spectro(x, sr) {
  if (sr !== SR) x = resample(x, sr, SR);
  const nf = Math.max(1, Math.floor((x.length - WIN) / HOP) + 1);
  const hann = new Float32Array(WIN); for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / WIN);
  const nb = WIN / 2, D = HI - LO + 1;
  const mag = new Array(nf), semi = new Array(nf), rms = new Float32Array(nf);
  const binOf = m => mtof(m) * WIN / SR;
  const edges = []; for (let m = LO; m <= HI + 1; m++) edges.push(binOf(m - 0.5));
  const re = new Float64Array(WIN), im = new Float64Array(WIN);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    for (let i = 0; i < WIN; i++) { const v = x[f * HOP + i] || 0; re[i] = v * hann[i]; im[i] = 0; e += v * v; }
    rms[f] = Math.sqrt(e / WIN);
    fft(re, im);
    const mg = new Float32Array(nb);
    for (let k = 0; k < nb; k++) mg[k] = Math.hypot(re[k], im[k]);
    mag[f] = mg;
    const s = new Float32Array(D);
    for (let d = 0; d < D; d++) {
      const a = edges[d], b = edges[d + 1];
      let v = 0;
      const k0 = Math.floor(a), k1 = Math.ceil(b);
      for (let k = k0; k <= k1 && k < nb; k++) { const w = Math.max(0, Math.min(k + 0.5, b) - Math.max(k - 0.5, a)); v = Math.max(v, mg[k] * Math.min(1, w + 0.5)); }
      s[d] = v;
    }
    semi[f] = s;
  }
  return { nf, mag, semi, rms, hopSec: HOP / SR, D };
}
function resample(x, from, to) {
  const r = from / to, n = Math.floor(x.length / r), y = new Float32Array(n);
  // filtro passa-basso semplice prima di decimare
  let src = x;
  if (r > 1.01) {
    const k = Math.max(1, Math.round(r)); src = new Float32Array(x.length); let acc = 0;
    for (let i = 0; i < x.length; i++) { acc += x[i]; if (i >= k) acc -= x[i - k]; src[i] = acc / Math.min(i + 1, k); }
  }
  for (let i = 0; i < n; i++) { const p = i * r, i0 = Math.floor(p), fr = p - i0; y[i] = (src[i0] || 0) * (1 - fr) + (src[i0 + 1] || 0) * fr; }
  return y;
}
/* caratteristiche per l'allineamento: log-compressione + normalizzazione */
function features(sp) {
  const F = new Array(sp.nf);
  let gmax = 1e-9; for (const s of sp.semi) for (const v of s) if (v > gmax) gmax = v;
  for (let f = 0; f < sp.nf; f++) {
    const s = sp.semi[f], v = new Float32Array(sp.D + 12);
    let n = 0;
    for (let d = 0; d < sp.D; d++) { const y = Math.log(1 + 100 * s[d] / gmax); v[d] = y; v[sp.D + ((d + LO) % 12)] += y * 0.5; }
    for (const y of v) n += y * y; n = Math.sqrt(n) || 1;
    for (let d = 0; d < v.length; d++) v[d] /= n;
    F[f] = v;
  }
  return F;
}
/* flusso spettrale (attacchi) su finestra corta: tempi in secondi al centro della finestra */
function onsets(x, sr) {
  if (sr !== SR) x = resample(x, sr, SR);
  const W = 1024, H = 256, nb = 240; // fino a ~5 kHz
  const nf = Math.max(1, Math.floor((x.length - W) / H) + 1);
  const hann = new Float32Array(W); for (let i = 0; i < W; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / W);
  const re = new Float64Array(W), im = new Float64Array(W);
  let prev = new Float32Array(nb), prev2 = new Float32Array(nb);
  const o = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    for (let i = 0; i < W; i++) { re[i] = (x[f * H + i] || 0) * hann[i]; im[i] = 0; }
    fft(re, im);
    const cur = new Float32Array(nb); let s = 0;
    for (let k = 1; k < nb; k++) { cur[k] = Math.log(1 + 1000 * Math.hypot(re[k], im[k])); const d = cur[k] - Math.max(prev[k], prev2[k] * 0.98); if (d > 0) s += d; }
    o[f] = s; prev2 = prev; prev = cur;
  }
  // togli la tendenza locale (media mobile) per avere picchi netti
  const out = new Float32Array(nf), w = 8;
  for (let f = 0; f < nf; f++) { let m = 0, c = 0; for (let q = Math.max(0, f - w); q <= Math.min(nf - 1, f + w); q++) { m += o[q]; c++; } out[f] = Math.max(0, o[f] - m / c); }
  return { curve: out, hop: H / SR, t0: W / 2 / SR };
}
function pool(F, k) { if (k <= 1) return F; const out = []; for (let i = 0; i < F.length; i += k) { const v = new Float32Array(F[0].length); let c = 0; for (let j = i; j < Math.min(F.length, i + k); j++, c++) for (let d = 0; d < v.length; d++) v[d] += F[j][d]; let n = 0; for (const y of v) n += y * y; n = Math.sqrt(n) || 1; for (let d = 0; d < v.length; d++) v[d] /= n; out.push(v); } return out; }

/* DTW a sottosequenza con pendenza limitata (tra 1/2 e 2): lo spartito (A) intero,
   la registrazione (B) può avere silenzi prima e dopo. */
function dtw(A, B) {
  const N = A.length, M = B.length, dim = A[0].length;
  const dir = new Uint8Array(N * M);
  const INF = 1e30;
  let p2 = new Float32Array(M).fill(INF), p1 = new Float32Array(M), cur = new Float32Array(M);
  const cRow1 = new Float32Array(M), cRow0 = new Float32Array(M);
  const dist = (a, b) => { let s = 0; for (let d = 0; d < dim; d++) s += a[d] * b[d]; return 1 - s; };
  for (let j = 0; j < M; j++) { cRow1[j] = dist(A[0], B[j]); p1[j] = cRow1[j]; }
  let prevC = cRow1;
  for (let i = 1; i < N; i++) {
    const a = A[i], c = (i % 2) ? cRow0 : cRow1;
    for (let j = 0; j < M; j++) c[j] = dist(a, B[j]);
    cur[0] = INF;
    for (let j = 1; j < M; j++) {
      let best = p1[j - 1], d = 0;                                   // (1,1)
      if (j >= 2) { const v = p1[j - 2] + c[j - 1]; if (v < best) { best = v; d = 1; } }   // (1,2)
      if (i >= 2) { const v = p2[j - 1] + prevC[j]; if (v < best) { best = v; d = 2; } }   // (2,1)
      cur[j] = best + c[j]; dir[i * M + j] = d;
    }
    prevC = c;
    const t = p2; p2 = p1; p1 = cur; cur = t;
  }
  let j = 0, best = Infinity;
  for (let k = 0; k < M; k++) if (p1[k] < best) { best = p1[k]; j = k; }
  const map = new Int32Array(N).fill(-1);
  let i = N - 1;
  map[i] = j;
  while (i > 0 && j > 0) {
    const d = dir[i * M + j];
    if (d === 0) { i--; j--; map[i] = j; }
    else if (d === 1) { i--; j -= 2; map[i] = Math.max(0, j); }
    else { map[i - 1] = j; i -= 2; j--; if (i >= 0) map[i] = j; }
  }
  for (let q = 0; q < N; q++) if (map[q] < 0) map[q] = q ? map[q - 1] : 0;
  return { map, cost: best / N };
}

/* forza di una nota (armoniche) in uno spettro medio */
function harmonicStrength(spec, midi) {
  let s = 0;
  for (let h = 1; h <= 5; h++) {
    const b = mtof(midi) * h * WIN / SR;
    if (b >= spec.length - 2) break;
    const k = Math.round(b);
    let v = 0; for (let q = k - 1; q <= k + 1; q++) v = Math.max(v, spec[q] || 0);
    s += v * Math.pow(0.8, h - 1);
  }
  return s;
}
function meanSpec(sp, f0, f1) {
  f0 = Math.max(0, f0); f1 = Math.min(sp.nf - 1, f1);
  const nb = sp.mag[0].length, out = new Float32Array(nb); let c = 0;
  for (let f = f0; f <= f1; f++, c++) { const m = sp.mag[f]; for (let k = 0; k < nb; k++) out[k] += m[k]; }
  if (c) for (let k = 0; k < nb; k++) out[k] /= c;
  return out;
}

/* analisi completa: score = parseMusicXML/parseMIDI; audio Float32Array mono a sr */
function analyze(score, audio, sr, opts) {
  opts = opts || {};
  const played = expand(score, opts.repeats !== false, opts.range);
  if (!played.notes.length) throw new Error('Nel tratto scelto non ci sono note');
  const rec = spectro(audio, sr);
  const recF = features(rec);
  const ons = onsets(audio, sr);
  // inizio e fine del suono nella registrazione
  let rmax = 0; for (const v of rec.rms) rmax = Math.max(rmax, v);
  if (rmax < 1e-4) throw new Error('La registrazione è muta: controlla il microfono');
  // tempo di riferimento: dal file, oppure stimato dalla durata
  let active = 0; for (const v of rec.rms) if (v > rmax * 0.05) active++;
  const activeSec = active * rec.hopSec;
  const bpmRef = opts.bpm || score.tempo || Math.max(30, Math.min(200, Math.round(played.totalQ / Math.max(1, activeSec) * 60)));
  let bestRun = null;
  for (const shift of (opts.shift != null ? [opts.shift] : [0, -12, 12])) {
    const ev = toEvents(played, bpmRef, shift);
    const totalSec = played.totalQ * 60 / bpmRef;
    const syn = renderNotes(ev, SR, totalSec, { tail: 0.4 });
    const ssp = spectro(syn, SR);
    const synF = features(ssp);
    const k = Math.max(1, Math.ceil(Math.sqrt(synF.length * recF.length / 6e6)));
    const A = pool(synF, k), B = pool(recF, k);
    const r = dtw(A, B);
    if (!bestRun || r.cost < bestRun.r.cost) bestRun = { shift, ev, r, k, ssp };
  }
  const { shift, ev, r, k } = bestRun;
  const hop = rec.hopSec;
  // mappa tempo-spartito -> tempo-registrazione (interpolata)
  const mapT = t => {
    const c = WIN / 2 / SR, fi = (t - c) / hop / k, i0 = Math.max(0, Math.min(r.map.length - 1, Math.floor(fi)));
    const i1 = Math.min(r.map.length - 1, i0 + 1), fr = Math.max(0, Math.min(1, fi - i0));
    return ((r.map[i0] * (1 - fr) + r.map[i1] * fr) * k + (k - 1) / 2) * hop + c;
  };
  // gruppi di attacco (accordi)
  const groups = [];
  ev.forEach(e => { const g = groups[groups.length - 1]; if (g && Math.abs(g.t - e.t) < 1e-4) g.ev.push(e); else groups.push({ t: e.t, q: e.n.startQ, ev: [e] }); });
  // affina ogni attacco sul picco di flusso più vicino (finestra corta)
  const oc = ons.curve, oh = ons.hop;
  const srt = Array.from(oc).filter(v => v > 0).sort((a, b) => a - b);
  const oRef = srt[Math.floor(srt.length * 0.9)] || 1;
  const isPeak = f => oc[f] > 0 && oc[f] >= oc[f - 1] && oc[f] >= oc[f + 1];
  const winF = Math.round(0.13 / oh);
  const snap = (g, tGuess, back, fwd, flat) => {
    const guess = (tGuess - ons.t0) / oh;
    let bf = -1, bv = 0;
    for (let f = Math.round(guess) - back; f <= Math.round(guess) + fwd; f++) {
      if (f < 1 || f >= oc.length - 1 || !isPeak(f)) continue;
      const v = flat ? oc[f] : oc[f] * (1 - 0.5 * Math.abs(f - guess) / Math.max(back, fwd));
      if (v > bv) { bv = v; bf = f; }
    }
    g.snapped = bf >= 0 && oc[bf] > oRef * 0.25;
    g.tRec = g.snapped ? bf * oh + ons.t0 : tGuess;
  };
  groups.forEach((g, gi) => { if (gi) snap(g, mapT(g.t), winF, winF); });
  // il primo attacco: la DTW a sottosequenza tende a sbagliarlo; lo ricavo dai successivi
  if (groups.length > 2) {
    const g1 = groups[1], g2 = groups[2], g0 = groups[0];
    const ratio = (g2.tRec - g1.tRec) / Math.max(1e-3, g2.t - g1.t);
    snap(g0, g1.tRec - (g1.t - g0.t) * Math.max(0.5, Math.min(2, ratio)), winF * 2, winF);
  } else snap(groups[0], mapT(groups[0].t), winF * 4, winF * 2, true);
  for (let i = 1; i < groups.length; i++) if (groups[i].tRec <= groups[i - 1].tRec + 0.02) { groups[i].tRec = groups[i - 1].tRec + 0.02; }
  const frameStart = t => Math.ceil((t * SR) / HOP);        // prima finestra lunga che comincia dopo t
  const frameEndBefore = t => Math.floor((t * SR - WIN) / HOP); // ultima finestra lunga che finisce prima di t
  // verifica delle note: 1) spettri dopo/prima di ogni attacco
  const W = groups.map((g, gi) => {
    const next = groups[gi + 1];
    const f0 = frameStart(g.tRec - 0.01);
    const room = next ? Math.max(1, frameStart(next.tRec) - f0 - Math.round(WIN / HOP / 2)) : 4;
    const post = meanSpec(rec, f0, f0 + Math.min(3, room));
    const pe = frameEndBefore(g.tRec);
    const pre = meanSpec(rec, pe - 1, pe);
    const flux = post.map((v, i) => Math.max(0, v - pre[i] * 0.9));
    const S = {}, Sf = {}, Sp = {};
    let maxS = 0, maxF = 0, maxP = 0;
    for (let m = 40; m <= 88; m++) {
      S[m] = harmonicStrength(post, m); Sf[m] = harmonicStrength(flux, m); Sp[m] = harmonicStrength(pre, m);
      maxS = Math.max(maxS, S[m]); maxF = Math.max(maxF, Sf[m]); maxP = Math.max(maxP, Sp[m]);
    }
    return { S, Sf, Sp, maxS, maxF, maxP };
  });
  // livello tipico di una nota suonata in questa registrazione
  const med = arr => { const x = arr.slice().sort((a, b) => a - b); return x[Math.floor(x.length / 2)] || 1e-9; };
  const refS = med(W.map(w => w.maxS)), refF = med(W.map(w => w.maxF));
  const results = [];
  groups.forEach((g, gi) => {
    const { S, Sf, Sp, maxS, maxF, maxP } = W[gi];
    const expected = g.ev.map(e => e.midi);
    g.ev.forEach(e => {
      const m = e.midi;
      // rapporto con la nota più forte del momento, e livello assoluto rispetto al resto del brano
      const ra = S[m] / Math.max(maxS, refS * 0.3), rf = Sf[m] / Math.max(maxF, refF * 0.3);
      const ringing = Sp[m] / Math.max(maxP, refS * 0.3) > 0.3; // stessa nota già nell'aria
      const presence = Math.min(1, ringing ? rf : Math.max(0.8 * ra, rf));
      let status = 'ok', wrong = null;
      let bestN = null, bestV = 0;
      for (let d = -3; d <= 3; d++) {
        if (!d) continue; const z = m + d; if (expected.includes(z) || z < 40 || z > 88) continue;
        const v = Math.max(Sf[z] / Math.max(maxF, refF * 0.3), 0.6 * S[z] / Math.max(maxS, refS * 0.3));
        if (v > bestV) { bestV = v; bestN = z; }
      }
      const thr = opts.severity || 1;
      if (presence < 0.18 * thr) status = 'manca';
      else if (presence < 0.35 * thr) status = 'debole';
      if (bestN != null && bestV > 0.45 && bestV > presence * 1.6) { status = 'sbagliata'; wrong = bestN; }
      results.push({ ref: e.n.ref, id: e.n.id, k: e.n.k, measure: e.n.measure, midi: m, startQ: e.n.startQ, tRec: +g.tRec.toFixed(3), status, wrong, presence: +presence.toFixed(2), snapped: g.snapped });
    });
  });
  // ritmo: regressione locale tempo-registrazione vs quarti (finestra mobile)
  const pts = groups.filter(g => g.snapped).map(g => ({ q: g.q, t: g.tRec }));
  const winQ = Math.max(4, (score.beats * 4 / score.beatType) * 2);
  const localFit = q => {
    const w = pts.filter(p => Math.abs(p.q - q) <= winQ);
    if (w.length < 3) return null;
    let sq = 0, st = 0, sqq = 0, sqt = 0; for (const p of w) { sq += p.q; st += p.t; sqq += p.q * p.q; sqt += p.q * p.t; }
    const n = w.length, den = n * sqq - sq * sq; if (Math.abs(den) < 1e-9) return null;
    const b = (n * sqt - sq * st) / den, a = (st - b * sq) / n;
    return { a, b };
  };
  const timing = {};
  groups.forEach(g => {
    if (!g.snapped) return;
    const fit = localFit(g.q); if (!fit || fit.b <= 0) return;
    const dev = g.tRec - (fit.a + fit.b * g.q);
    timing[g.q] = { dev, spq: fit.b };
  });
  results.forEach(rn => { const t = timing[rn.startQ]; rn.dev = t ? Math.round(t.dev * 1000) : null; if (t && Math.abs(t.dev) > (opts.timingTol || 0.12)) rn.rhythm = t.dev > 0 ? 'in ritardo' : 'in anticipo'; });
  // per battuta (in ordine di esecuzione)
  const per = played.measures.map(m => {
    const rs = results.filter(x => x.k === m.k);
    const ok = rs.filter(x => x.status === 'ok').length;
    const gm = groups.filter(g => g.q >= m.startQ - 1e-6 && g.q < m.startQ + m.lenQ - 1e-6 && g.snapped);
    let bpm = null;
    if (gm.length >= 2) { const a = gm[0], b = gm[gm.length - 1]; if (b.q > a.q) bpm = 60 * (b.q - a.q) / (b.tRec - a.tRec); }
    const offs = rs.filter(x => x.rhythm).length;
    return { measure: m.measure, k: m.k, notes: rs.length, ok, acc: rs.length ? ok / rs.length : 1, rhythmOff: offs, bpm: bpm && isFinite(bpm) ? Math.round(bpm) : null };
  });
  const total = results.length, okN = results.filter(x => x.status === 'ok').length;
  const withDev = results.filter(x => x.dev != null);
  const inTime = withDev.filter(x => !x.rhythm).length;
  const bpms = per.map(p => p.bpm).filter(Boolean).sort((a, b) => a - b);
  const median = bpms.length ? bpms[Math.floor(bpms.length / 2)] : null;
  let sd = 0; if (bpms.length) { const mu = bpms.reduce((a, b) => a + b, 0) / bpms.length; sd = Math.sqrt(bpms.reduce((a, b) => a + (b - mu) ** 2, 0) / bpms.length); }
  const first = groups[0].tRec, last = groups[groups.length - 1].tRec;
  return {
    notes: results, measures: per, shift, debug: { groups: groups.map(g => ({ q: g.q, t: g.tRec, snapped: g.snapped })) },
    summary: {
      total, ok: okN, acc: total ? okN / total : 0,
      rhythm: withDev.length ? inTime / withDev.length : null,
      bpm: median, steadiness: median ? Math.max(0, 1 - sd / median) : null,
      seconds: Math.round(last - first), alignCost: +r.cost.toFixed(3), bpmRef
    }
  };
}

/* ---------- Esercizi generati (MusicXML con diteggiatura) ---------- */
function xmlFromSeq(title, seq, opts) {
  // seq: [{notes:[{midi(suono reale),s,f,fing}], dur: in quarti}]. Pentagramma (chiave di violino 8vb) + tablatura allineata.
  opts = opts || {};
  const beats = opts.beats || 4, bt = opts.beatType || 4, div = 24, mq = beats * 4 / bt, pick = opts.pickup || 0;
  const steps = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
  const sharp = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
  const pitch = m => { const pc = ((m % 12) + 12) % 12; return `<pitch><step>${steps[pc]}</step>${sharp[pc] ? '<alter>1</alter>' : ''}<octave>${Math.floor(m / 12) - 1}</octave></pitch>`; };
  const TYPES = [[4, 'whole', 0], [3, 'half', 1], [2, 'half', 0], [1.5, 'quarter', 1], [1, 'quarter', 0], [0.75, 'eighth', 1], [0.5, 'eighth', 0], [0.375, '16th', 1], [0.25, '16th', 0]];
  const ty = d => {
    if (Math.abs(d - 1 / 3) < 1e-6) return '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
    if (Math.abs(d - 1 / 6) < 1e-6) return '<type>16th</type><time-modification><actual-notes>6</actual-notes><normal-notes>4</normal-notes></time-modification>';
    if (Math.abs(d - 1 / 8) < 1e-6) return '<type>32nd</type>';
    const t = TYPES.find(x => Math.abs(x[0] - d) < 1e-6) || [d, 'quarter', 0]; return `<type>${t[1]}</type>${t[2] ? '<dot/>' : ''}`; };
  // dividi in battute
  const measures = []; let cur = [], q = 0, lim = pick || mq;
  for (const ev of seq) { cur.push(ev); q += ev.dur; if (q >= lim - 1e-4) { measures.push({ evs: cur, len: lim }); cur = []; q = 0; lim = mq; } }
  if (cur.length) measures.push({ evs: cur, len: q });
  // travature per gruppo di tempo (un quarto; tre crome nei tempi composti) (solo sul pentagramma) e gruppi di terzine/sestine
  const travi = d => [[1 / 8, 3], [1 / 6, 2], [0.25, 2], [0.375, 2], [1 / 3, 1], [0.5, 1], [0.75, 1]].reduce((a, [x, n]) => Math.abs(x - d) < 1e-6 ? n : a, 0);
  const irr = d => Math.abs(d - 1 / 3) < 1e-6 ? 3 : Math.abs(d - 1 / 6) < 1e-6 ? 6 : 0;
  const gq = bt === 8 && beats % 3 === 0 ? 1.5 : 1;
  const lega = (evs, da) => { // da = posizione della prima nota nella battuta (levare)
    const out = evs.map(() => ({ beam: '', tup: '' })), gruppi = []; let q = da, g = null, k0 = null;
    evs.forEach((ev, i) => { const k = Math.floor(q / gq + 1e-4); if (travi(ev.dur) && ev.notes.length) { if (g && k === k0) g.push(i); else { g = [i]; k0 = k; gruppi.push(g); } } else g = null; q += ev.dur; });
    for (const gr of gruppi) {
      if (gr.length > 1) for (let l = 1; l <= 3; l++) gr.forEach((i, j) => {
        if (travi(evs[i].dur) < l) return;
        const pr = j > 0 && travi(evs[gr[j - 1]].dur) >= l, po = j < gr.length - 1 && travi(evs[gr[j + 1]].dur) >= l;
        out[i].beam += `<beam number="${l}">${pr && po ? 'continue' : pr ? 'end' : po ? 'begin' : j ? 'backward hook' : 'forward hook'}</beam>`;
      });
      for (let j = 0; j < gr.length;) { const n = irr(evs[gr[j]].dur); if (n && j + n <= gr.length && gr.slice(j, j + n).every(i => irr(evs[i].dur) === n)) { out[gr[j]].tup = '<tuplet type="start" bracket="no" show-number="actual"/>'; out[gr[j + n - 1]].tup = '<tuplet type="stop"/>'; j += n; } else j++; }
    }
    return out;
  };
  const noteXml = (ev, staff, lg) => ev.notes.map((n, i) => `<note>${i ? '<chord/>' : ''}${pitch(n.midi)}<duration>${Math.round(ev.dur * div)}</duration><voice>${staff === 1 ? 1 : 5}</voice>${ty(ev.dur)}${staff === 1 ? '<stem>up</stem>' : ''}<staff>${staff}</staff>${lg && !i ? lg.beam : ''}<notations>${lg && !i ? lg.tup : ''}<technical>${staff === 1 && n.fing ? `<fingering>${n.fing}</fingering>` : ''}${staff === 1 && n.pluck ? `<pluck>${n.pluck}</pluck>` : ''}<string>${n.s}</string><fret>${n.f}</fret></technical></notations></note>`).join('');
  let body = '';
  measures.forEach((m, i) => {
    body += `<measure number="${pick ? i : i + 1}"${pick && i === 0 ? ' implicit="yes"' : ''}>`;
    const rp = opts.repeats || [];
    if (rp.some(r => r[0] === i && i > 0)) body += '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';
    if (i > 0 && opts.keys && opts.keys[i] != null) body += `<attributes><key><fifths>${opts.keys[i]}</fifths></key></attributes>`;
    if (i === 0) {
      body += `<attributes><divisions>${div}</divisions><key><fifths>${opts.fifths || 0}</fifths></key><time><beats>${beats}</beats><beat-type>${bt}</beat-type></time><staves>2</staves>`
        + `<clef number="1"><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef><clef number="2"><sign>TAB</sign><line>5</line></clef>`
        + `<staff-details number="2"><staff-lines>6</staff-lines>${[40, 45, 50, 55, 59, 64].map((t, k) => `<staff-tuning line="${k + 1}"><tuning-step>${steps[t % 12]}</tuning-step><tuning-octave>${Math.floor(t / 12) - 1}</tuning-octave></staff-tuning>`).join('')}</staff-details></attributes>`;
      body += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${opts.tempo || 60}</per-minute></metronome></direction-type><sound tempo="${opts.tempo || 60}"/></direction>`;
    }
    const lg = lega(m.evs, pick && i === 0 ? mq - pick : 0);
    body += m.evs.map((ev, k) => noteXml(ev, 1, lg[k])).join('');
    body += `<backup><duration>${Math.round(m.evs.reduce((a, e) => a + e.dur, 0) * div)}</duration></backup>`;
    body += m.evs.map((ev, k) => noteXml(ev, 2, { beam: '', tup: lg[k].tup })).join(''); // i gruppi irregolari servono anche qui: senza, la tablatura si disallinea
    if ((opts.repeats || []).some(r => r[1] === i)) body += '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>';
    else if (i === measures.length - 1) body += '<barline location="right"><bar-style>light-heavy</bar-style></barline>';
    body += '</measure>';
  });
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><work><work-title>${title}</work-title></work><identification><creator type="composer">${opts.composer || 'Esercizio'}</creator></identification><part-list><score-part id="P1"><part-name>Chitarra</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
}
const sf = (s, f, fing) => ({ s, f, midi: TUNING[s - 1] + f, fing: fing == null ? (f === 0 ? '0' : f <= 4 ? String(f) : '') : fing });
function exercises() {
  const list = [];
  // 1. Corde a vuoto, p e i-m alternati
  {
    const seq = [];
    for (const s of [6, 5, 4, 3, 2, 1]) for (let r = 0; r < 4; r++) seq.push({ notes: [sf(s, 0, '0')], dur: 1 });
    list.push({ id: 'es-vuote', titolo: 'Corde a vuoto', livello: 1, scopo: 'Suono pieno e regolare: pollice sui bassi, indice e medio alternati sui cantini.', tempo: 60, xml: xmlFromSeq('Corde a vuoto', seq, { tempo: 60 }) });
  }
  // 2. Scala di Do maggiore in prima posizione
  {
    const up = [[5, 3], [4, 0], [4, 2], [4, 3], [3, 0], [3, 2], [2, 0], [2, 1], [2, 3], [1, 0], [1, 1], [1, 3]];
    const path = up.concat(up.slice(0, -1).reverse());
    const seq = path.map(([s, f]) => ({ notes: [sf(s, f)], dur: 1 }));
    while (seq.length % 4) seq.push({ notes: [sf(5, 3)], dur: 1 });
    list.push({ id: 'es-scala-do', titolo: 'Scala di Do maggiore, prima posizione', livello: 1, scopo: 'Lettura delle note in prima posizione e alternanza i-m. Un dito per tasto.', tempo: 60, xml: xmlFromSeq('Scala di Do maggiore', seq, { tempo: 60 }) });
  }
  // 3. Cromatico 1-2-3-4
  {
    const seq = [];
    for (const s of [6, 5, 4, 3, 2, 1]) for (let f = 1; f <= 4; f++) seq.push({ notes: [sf(s, f, String(f))], dur: 0.5 });
    for (const s of [1, 2, 3, 4, 5, 6]) for (let f = 4; f >= 1; f--) seq.push({ notes: [sf(s, f, String(f))], dur: 0.5 });
    list.push({ id: 'es-cromatico', titolo: 'Cromatico 1-2-3-4', livello: 1, scopo: 'Indipendenza delle dita della sinistra: dita vicine alla tastiera, polpastrello subito dietro il tasto.', tempo: 60, xml: xmlFromSeq('Cromatico 1-2-3-4', seq, { tempo: 60 }) });
  }
  // 4-5. Arpeggi p-i-m-a e p-i-m-a-m-i su Do / La min / Re min / Sol7
  const chords = [
    { b: sf(5, 3, '3'), u: [sf(3, 0, '0'), sf(2, 1, '1'), sf(1, 0, '0')] },
    { b: sf(5, 0, '0'), u: [sf(3, 2, '2'), sf(2, 1, '1'), sf(1, 0, '0')] },
    { b: sf(4, 0, '0'), u: [sf(3, 2, '2'), sf(2, 3, '3'), sf(1, 1, '1')] },
    { b: sf(6, 3, '3'), u: [sf(3, 0, '0'), sf(2, 0, '0'), sf(1, 1, '1')] }
  ];
  {
    const seq = [];
    for (let rep = 0; rep < 2; rep++) for (const c of chords) { seq.push({ notes: [c.b], dur: 1 }); for (const n of c.u) seq.push({ notes: [n], dur: 1 }); }
    list.push({ id: 'es-arpeggio-pima', titolo: 'Arpeggio p-i-m-a', livello: 1, scopo: 'Do, La minore, Re minore, Sol7. Ogni dito su una corda: p sui bassi, i sulla 3ª, m sulla 2ª, a sulla 1ª.', tempo: 66, xml: xmlFromSeq('Arpeggio p-i-m-a', seq, { tempo: 66 }) });
  }
  {
    const seq = [];
    for (const c of chords) { seq.push({ notes: [c.b], dur: 0.5 }); for (const n of [c.u[0], c.u[1], c.u[2], c.u[1], c.u[0]]) seq.push({ notes: [n], dur: 0.5 }); seq.push({ notes: [c.u[1]], dur: 0.5 }); seq.push({ notes: [c.u[2]], dur: 0.5 }); }
    list.push({ id: 'es-arpeggio-pimami', titolo: 'Arpeggio p-i-m-a-m-i', livello: 2, scopo: 'Arpeggio in crome avanti e indietro: mano destra ferma, si muovono solo le dita.', tempo: 60, xml: xmlFromSeq('Arpeggio p-i-m-a-m-i', seq, { tempo: 60 }) });
  }
  // 6. Bicordi: basso + melodia (pollice e dita insieme)
  {
    const seq = [];
    const mel = [[1, 0], [2, 3], [2, 1], [2, 0], [3, 2], [2, 0], [2, 1], [1, 0]];
    const bass = [6, 5, 4, 6, 5, 4, 5, 6];
    mel.forEach(([s, f], i) => { seq.push({ notes: [sf(bass[i], 0, '0'), sf(s, f)], dur: 2 }); });
    list.push({ id: 'es-bicordi', titolo: 'Basso e melodia insieme', livello: 2, scopo: 'Pollice e dito pizzicano nello stesso istante: le due note devono partire insieme.', tempo: 60, xml: xmlFromSeq('Basso e melodia insieme', seq, { tempo: 60 }) });
  }
  // 7. Legati ascendenti e discendenti
  {
    const seq = [];
    for (const s of [1, 2, 3]) for (let r = 0; r < 2; r++) { seq.push({ notes: [sf(s, 0, '0')], dur: 0.5 }); seq.push({ notes: [sf(s, 2, '2')], dur: 0.5 }); seq.push({ notes: [sf(s, 2, '2')], dur: 0.5 }); seq.push({ notes: [sf(s, 0, '0')], dur: 0.5 }); }
    list.push({ id: 'es-legati', titolo: 'Legati 0-2 e 2-0', livello: 2, scopo: 'Legato ascendente: il dito cade come un martelletto. Discendente: il dito tira la corda verso il basso.', tempo: 56, xml: xmlFromSeq('Legati 0-2 e 2-0', seq, { tempo: 56 }) });
  }
  // 8+. Scale in prima posizione, arpeggi, cambi: generati, una diteggiatura sola e semplice (un dito per tasto)
  {
    const SU = { 'Sol maggiore': [[43, 45, 47, 48, 50, 52, 54, 55, 57, 59, 60, 62, 64, 66, 67], 1, 1], 'Re maggiore': [[50, 52, 54, 55, 57, 59, 61, 62, 64, 66, 67], 2, 1], 'La minore naturale': [[45, 47, 48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69], 0, 1], 'Mi minore naturale': [[40, 42, 43, 45, 47, 48, 50, 52, 54, 55, 57, 59, 60, 62, 64, 66, 67], 1, 1], 'Fa maggiore': [[41, 43, 45, 46, 48, 50, 52, 53, 55, 57, 58, 60, 62, 64, 65], -1, 2], 'La maggiore': [[45, 47, 49, 50, 52, 54, 56, 57, 59, 61, 62, 64, 66, 68, 69], 3, 2], 'Mi maggiore': [[40, 42, 44, 45, 47, 49, 51, 52, 54, 56, 57, 59, 61, 63, 64, 66, 68], 4, 2] };
    const dove = m => { for (let s = 1; s <= 6; s++) { const f = m - TUNING[s - 1]; if (f >= 0 && f <= 4) return sf(s, f); } return sf(1, m - 64, '4'); };
    for (const [nome, [su, diesis, liv]] of Object.entries(SU)) {
      const seq = su.concat(su.slice(0, -1).reverse()).map(m => ({ notes: [dove(m)], dur: 1 })); while (seq.length % 4) seq.push({ notes: [dove(su[0])], dur: 1 });
      list.push({ id: 'es-scala-' + nome.toLowerCase().replace(/ /g, '-'), titolo: 'Scala di ' + nome, livello: liv, scopo: 'In prima posizione, con le corde a vuoto. Alterna indice e medio senza mai ripetere lo stesso dito.', tempo: 60, xml: xmlFromSeq('Scala di ' + nome, seq, { tempo: 60, fifths: diesis }) });
    }
  }
  {
    // disegni sugli stessi quattro accordi: 0 = basso, 1 = terza corda, 2 = seconda, 3 = prima
    const DIS = [['p-m-i-a', [0, 2, 1, 3], 2], ['p-a-m-i', [0, 3, 2, 1], 2], ['p-i-m-i', [0, 1, 2, 1], 1], ['p-i-m-i-a-i-m-i', [0, 1, 2, 1, 3, 1, 2, 1], 2], ['p-a-i-m', [0, 3, 1, 2], 2]];
    for (const [nome, d, liv] of DIS) {
      const seq = []; for (const c of chords) for (let k = 0; k < 8; k++) { const x = d[k % d.length]; seq.push({ notes: [x ? c.u[x - 1] : c.b], dur: .5 }); }
      list.push({ id: 'es-arpeggio-' + nome.replace(/-/g, ''), titolo: 'Arpeggio ' + nome, livello: liv, scopo: 'Do, La minore, Re minore, Sol7. Prepara la mano sinistra prima del basso, la destra resta ferma.', tempo: 56, xml: xmlFromSeq('Arpeggio ' + nome, seq, { tempo: 56 }) });
    }
    const pl = []; for (const c of chords) { pl.push({ notes: [c.b], dur: 1 }); for (let k = 0; k < 3; k++) pl.push({ notes: c.u.slice(), dur: 1 }); }
    list.push({ id: 'es-basso-accordo', titolo: 'Basso e accordo', livello: 2, scopo: 'Il pollice suona il basso, poi i-m-a insieme: le tre note devono partire nello stesso istante.', tempo: 60, xml: xmlFromSeq('Basso e accordo', pl, { tempo: 60 }) });
    const ca = []; for (let r = 0; r < 2; r++) for (const c of chords) { ca.push({ notes: [c.b, ...c.u], dur: 2 }); ca.push({ notes: [c.b, ...c.u], dur: 2 }); }
    list.push({ id: 'es-cambi', titolo: 'Cambi di accordo', livello: 2, scopo: 'Do, La minore, Re minore, Sol7 pieni: due volte ciascuno. Conta il cambio, non la velocità.', tempo: 50, xml: xmlFromSeq('Cambi di accordo', ca, { tempo: 50 }) });
  }
  return list;
}

/* ---------- Brani pronti (pubblico dominio, arrangiamenti semplici) ---------- */
function pieces() {
  const L = [], N = (s, f) => sf(s, f);
  const ev = (dur, ...ns) => ({ notes: ns, dur });
  // corda/tasto per nome (suono reale), prima posizione
  const P = { E2: [6, 0], F2: [6, 1], G2: [6, 3], A2: [5, 0], B2: [5, 2], C3: [5, 3], D3: [4, 0], E3: [4, 2], F3: [4, 3], 'F#3': [4, 4], G3: [3, 0], 'G#3': [3, 1], A3: [3, 2], B3: [2, 0], C4: [2, 1], D4: [2, 3], 'D#4': [2, 4], E4: [1, 0], F4: [1, 1], 'F#4': [1, 2], G4: [1, 3], A4: [1, 5], B4: [1, 7], C5: [1, 8], D5: [1, 10], E5: [1, 12] };
  const n = name => N(P[name][0], P[name][1]);
  const line = (str, dur) => str.split(' ').map(t => { const [nm, d] = t.split(':'); return ev(d ? +d : dur, ...nm.split('+').map(n)); });
  // Inno alla gioia (Beethoven), melodia
  {
    const seq = line('E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4:1.5 D4:0.5 D4:2 E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 D4:1.5 C4:0.5 C4:2', 1);
    L.push({ id: 'pd-inno-gioia', titolo: 'Inno alla gioia', autore: 'L. van Beethoven (melodia)', livello: 1, tempo: 80, scopo: 'Melodia sulle prime due corde: il primo test per Corde.', xml: xmlFromSeq('Inno alla gioia', seq, { tempo: 80, composer: 'L. van Beethoven' }) });
  }
  // Minuetto in Sol (Petzold, dal Quaderno di Anna Magdalena Bach), prime 8 battute, melodia
  {
    const seq = line('D4 G3:0.5 A3:0.5 B3:0.5 C4:0.5 D4 G3 G3 E4 C4:0.5 D4:0.5 E4:0.5 F#4:0.5 G4 G3 G3 C4 D4:0.5 C4:0.5 B3:0.5 A3:0.5 B3 C4:0.5 B3:0.5 A3:0.5 G3:0.5 F#3 G3:0.5 A3:0.5 B3:0.5 G3:0.5 B3 A3:2', 1);
    L.push({ id: 'pd-minuetto-sol', titolo: 'Minuetto in Sol', autore: 'C. Petzold (melodia, battute 1–8)', livello: 1, tempo: 90, scopo: 'Crome e semiminime in 3/4, prima posizione. Classico dei metodi.', xml: xmlFromSeq('Minuetto in Sol', seq, { tempo: 90, beats: 3, fifths: 1, composer: 'C. Petzold' }) });
  }
  // Per Elisa (Beethoven), tema, come la suona Danilo: melodia + arpeggio del basso (la mano sinistra del piano),
  // tutto in semicrome; sotto il Si usa il Si della 5ª corda (II tasto), non il Mi a vuoto
  {
    const q = 0.25;
    const seq = [].concat(
      line('E4 D#4', q),
      line('E4 D#4 E4 B3 D4 C4', q),
      [ev(q, n('A2'), n('A3'))], line('E3 A3 C3 E3 A3', q),
      [ev(q, n('B2'), n('B3'))], line('E3 G#3 E3 G#3 B3', q),
      [ev(q, n('A2'), n('C4'))], line('E3 A3 E3 E4 D#4', q),
      line('E4 D#4 E4 B3 D4 C4', q),
      [ev(q, n('A2'), n('A3'))], line('E3 A3 C3 E3 A3', q),
      [ev(q, n('B2'), n('B3'))], line('E3 G#3 E3 C4 B3', q),
      [ev(q, n('A2'), n('A3'))], line('E3', q), line('A3', 1));
    L.push({ id: 'pd-per-elisa', titolo: 'Per Elisa (tema)', autore: 'L. van Beethoven, versione di Danilo', livello: 2, tempo: 60, scopo: 'Il tema con l’arpeggio del basso, come lo suoni tu: melodia sui cantini, basso La a vuoto e Si sulla 5ª corda.', xml: xmlFromSeq('Per Elisa (tema)', seq, { tempo: 60, beats: 3, beatType: 8, pickup: 0.5, composer: 'L. van Beethoven' }) });
  }
  // Romance anonima ("Giochi proibiti", "Spanish Romance"), completa: trascritta dall'edizione di Yuichi Nakatani
  // (IMSLP, pubblico dominio). Terzine melodia (a) + due voci interne, basso col pollice. Tolta l'acciaccatura di b. 5.
  // Ordine delle terzine come lo suona Danilo: melodia, poi la corda più acuta, poi la più grave (a-m-i);
  // Nakatani scrive melodia, voce grave, voce acuta (a-i-m).
  {
    const t = 1 / 3, seq = [];
    // bar(melodia [[corda,tasto]x3], voce interna 1, voce interna 2, bassi per tempo [b1, b2, b3] o un basso solo)
    const bar = (mel, i1, i2, bass) => mel.forEach((m, k) => {
      const b = Array.isArray(bass[0]) ? bass[k] : (k === 0 ? bass : null);
      seq.push(ev(t, ...(b ? [N(b[0], b[1])] : []), N(m[0], m[1]))); seq.push(ev(t, N(i2[0], i2[1]))); seq.push(ev(t, N(i1[0], i1[1])));
    });
    const c1 = (...fr) => fr.map(f => [1, f]);
    const E2 = [6, 0], A2 = [5, 0], B2v = [6, 7], B2 = [5, 2], Fs2 = [6, 2], G3 = [3, 0], B3 = [2, 0];
    // Mi minore
    bar(c1(7, 7, 7), G3, B3, E2); bar(c1(7, 5, 3), G3, B3, E2); bar(c1(3, 2, 0), G3, B3, E2); bar(c1(0, 3, 7), G3, B3, E2);
    bar(c1(12, 12, 12), G3, B3, E2); bar(c1(12, 10, 8), G3, B3, E2);
    bar(c1(8, 7, 5), [3, 5], [2, 5], A2); bar(c1(5, 7, 8), [3, 5], [2, 5], A2);
    bar(c1(7, 8, 7), [3, 8], [2, 7], B2v); bar(c1(11, 8, 7), [3, 8], [2, 7], B2v);
    bar(c1(7, 5, 3), G3, B3, E2); bar(c1(3, 2, 0), G3, B3, E2);
    bar(c1(2, 2, 2), [3, 2], B3, B2); bar(c1(2, 3, 2), [3, 2], B3, B2);
    bar(c1(0, 0, 0), G3, B3, [[4, 2], [5, 2], [6, 3]]);
    seq.push(ev(3, N(6, 0), N(3, 0), N(2, 0), N(1, 0)));
    // Mi maggiore
    const Gs3 = [3, 1];
    bar(c1(4, 4, 4), Gs3, B3, E2); bar(c1(4, 2, 0), Gs3, B3, E2);
    bar([[1, 0], [2, 4], [2, 4]], [4, 4], [3, 2], Fs2); bar([[2, 4], [2, 3], [2, 4]], [4, 4], [3, 2], Fs2);
    bar(c1(9, 9, 9), [3, 8], [2, 7], B2v); bar(c1(9, 11, 9), [3, 8], [2, 7], B2v);
    bar(c1(9, 7, 7), [3, 9], [2, 9], E2); bar(c1(7, 9, 11), [3, 9], [2, 9], E2);
    bar(c1(12, 12, 12), [3, 9], [2, 9], E2); bar(c1(12, 11, 10), [3, 9], [2, 9], E2);
    bar(c1(9, 9, 9), [3, 6], [2, 5], A2); bar(c1(9, 7, 5), [3, 6], [2, 5], A2);
    bar(c1(4, 4, 4), Gs3, B3, B2); bar(c1(4, 5, 2), [3, 2], [2, 4], B2);
    bar(c1(0, 0, 0), Gs3, B3, [[4, 2], [5, 2], [6, 4]]);
    seq.push(ev(3, N(6, 0), N(3, 1), N(2, 0), N(1, 0)));
    L.push({ id: 'pd-romance', titolo: 'Giochi proibiti — Romance', autore: 'Anonimo (attribuita a Sor), ed. Y. Nakatani', livello: 3, tempo: 60, scopo: 'Terzine a-m-i (melodia, 2ª corda, 3ª corda) con la melodia sul cantino, pollice sul basso. Seconda parte in Mi maggiore con barré al VII e al IX.',
      xml: xmlFromSeq('Spanish Romance', seq, { tempo: 60, beats: 3, fifths: 1, keys: { 16: 4 }, repeats: [[0, 15], [16, 31]], composer: 'Anonimo' }) });
  }
  return L;
}

/* posizioni: per ogni battuta l'accordo (dalle note, pesate per durata, basso più importante) e la forma della mano sinistra (corda/tasto) */
const RADICI = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'Sib', 'Si'];
const SIGLE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const TIPI = [
  { iv: [0, 4, 7], nome: ' maggiore', sig: '', pen: 0 }, { iv: [0, 3, 7], nome: ' minore', sig: 'm', pen: 0 },
  { iv: [0, 4, 7, 10], nome: '7', sig: '7', pen: 0.15 }, { iv: [0, 3, 7, 10], nome: ' minore 7', sig: 'm7', pen: 0.15 },
  { iv: [0, 4, 7, 11], nome: ' maggiore 7', sig: 'maj7', pen: 0.2 }, { iv: [0, 3, 6], nome: ' diminuito', sig: 'dim', pen: 0.25 }];
function accordo(notes) {
  if (!notes.length) return null;
  const w = new Array(12).fill(0); let tot = 0; const lo = notes.reduce((a, b) => b.midi < a.midi ? b : a).midi;
  for (const n of notes) { const k = ((n.midi % 12) + 12) % 12, x = Math.max(0.25, Math.min(1, n.durQ || 0.5)) * (n.midi === lo ? 1.5 : 1); w[k] += x; tot += x; }
  let best = null;
  for (let r = 0; r < 12; r++) for (const t of TIPI) {
    const pcs = t.iv.map(i => (r + i) % 12); let dentro = 0, manca = 0;
    for (const k of pcs) { if (w[k] > 0) dentro += w[k]; else manca++; }
    const fuori = tot - dentro;
    const sc = (dentro - 0.7 * fuori) / tot - 0.25 * manca - t.pen + (((lo % 12) + 12) % 12 === r ? 0.2 : 0) + (w[r] > 0 ? 0.1 : -0.3);
    if (!best || sc > best.sc) best = { sc, r, t };
  }
  if (!best || best.sc < 0.2) return null;
  return { nome: RADICI[best.r] + best.t.nome, sigla: SIGLE[best.r] + best.t.sig, r: best.r, terza: w[(best.r + best.t.iv[1]) % 12] > 0 };
}
function posizioni(score, capo = 0) {
  const prima = [];
  const out = score.measures.map((m, i) => {
    const ns = score.notes.filter(n => n.measure === i), dots = [], seen = new Set();
    for (const n of ns) { if (!n.string || n.fret < 0) continue; const k = n.string + ':' + n.fret; if (!seen.has(k)) { seen.add(k); dots.push({ s: n.string, f: n.fret }); } }
    // solo melodia (niente basso sotto il Sol della 3ª e niente note insieme): nessun accordo
    const insieme = ns.some(n => ns.some(z => z !== n && Math.abs(z.startQ - n.startQ) < 1e-6));
    const a = ns.some(n => n.midi < 55 + capo) || insieme ? accordo(capo ? ns.map(n => ({ ...n, midi: n.midi - capo })) : ns) : null; // col capo il nome è quello della forma che fa la mano
    // senza la terza (es. La-Mi-La) maggiore o minore è ambiguo: tengo quello dell'ultimo accordo con la stessa radice
    if (a && !a.terza) for (let j = i - 1; j >= 0; j--) { const q = prima[j]; if (q && q.r === a.r && q.terza) { a.nome = q.nome; a.sigla = q.sigla; break; } }
    prima[i] = a;
    return { measure: i, nome: a ? a.nome : '', sigla: a ? a.sigla : '', dots, chiave: (a ? a.sigla : '?') + '|' + dots.map(d => d.s + ':' + d.f).sort().join(',') };
  });
  return out;
}

/* aggiunge sotto il pentagramma il rigo TAB (6 linee, numeri dei tasti) a uno spartito che non ce l'ha.
   Le note del rigo 2 sono copie con corda/tasto (da quelle del file o dal calcolo delle posizioni); il parser le ignora. */
// accordatura (corda 6..1 in MIDI) ricavata dalle note che hanno già corda e tasto nel file: Re calante, capo… altrimenti standard
function accordatura(notes) {
  const std = [40, 45, 50, 55, 59, 64];
  return std.map((t, k) => {
    const s = 6 - k, cnt = {};
    for (const n of notes) if (n.string === s && n.fret >= 0) { const o = n.midiW - n.fret; cnt[o] = (cnt[o] || 0) + 1; }
    const best = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
    return best != null && best - t >= -2 && best - t <= 12 ? +best : t; // da Re calante (−2) a capo al 12°
  });
}
// capo e Re calante ricavati dall'accordatura del file (altezze reali, tasti relativi al capo)
function capoDa(notes) {
  const std = [40, 45, 50, 55, 59, 64], acc = accordatura(notes), d = acc.map((t, k) => t - std[k]);
  const k = d[1]; if (d.slice(1).some(x => x !== k) || k < 0 || k > 12) return { capo: 0, reCalante: false, acc };
  if (d[0] === k) return { capo: k, reCalante: false, acc };
  if (d[0] === k - 2) return { capo: k, reCalante: true, acc };
  return { capo: 0, reCalante: false, acc };
}
function addTab(xml, notes, DOMParserImpl) {
  const P = DOMParserImpl || root.DOMParser, doc = new P().parseFromString(xml, 'application/xml'), score = doc.documentElement;
  // ha già il rigo TAB (spartiti generati qui): sul pentagramma niente numeri romani, e le dita della mano destra (p i m a) si vedono sotto le note
  if (/<sign>\s*TAB\s*<\/sign>/.test(xml)) return xml.replace(/<note>[\s\S]*?<\/note>/g, nt => /<staff>2<\/staff>/.test(nt) ? nt : nt.replace(/<string>\d+<\/string>|<fret>\d+<\/fret>/g, '').replace(/<pluck>(\w)<\/pluck>/g, '<fingering placement="below">$1</fingering>'));
  if (!score || !/score-partwise/.test(score.localName)) return xml;
  const parts = kids(score, 'part'); if (!parts.length) return xml;
  const plist = kid(score, 'part-list'); let pid = parts[0].getAttribute('id');
  if (plist) for (const sp of kids(plist, 'score-part')) if (/guit|chitar/i.test(txt(sp, 'part-name', ''))) { pid = sp.getAttribute('id'); break; }
  const part = parts.find(p => p.getAttribute('id') === pid) || parts[0];
  const mlist = kids(part, 'measure');
  for (const m of mlist) for (const a of kids(m, 'attributes')) { const st = kid(a, 'staves'); if (st && +st.textContent > 1) return xml; } // già su più righi: non tocco
  const pos = {}; for (const n of notes) pos[n.measure + '|' + Math.round(n.inMeasureQ * 96) + '|' + n.midiW] = n;
  const mk = (name, text) => { const e = doc.createElement(name); if (text != null) e.textContent = text; return e; };
  const STEPS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
  let div = 1; const lastTie = {};
  mlist.forEach((m, mi) => {
    if (mi === 0) {
      let a = kid(m, 'attributes'); if (!a) { a = mk('attributes'); m.insertBefore(a, m.firstChild); }
      for (const cl of kids(a, 'clef')) if (!cl.getAttribute('number')) cl.setAttribute('number', '1');
      if (!kids(a, 'clef').length) { const cl = mk('clef'); cl.setAttribute('number', '1'); cl.append(mk('sign', 'G'), mk('line', '2'), mk('clef-octave-change', '-1')); a.append(cl); }
      const after = ['divisions', 'key', 'time'], ref = elems(a).find(e => !after.includes(e.localName)) || null;
      a.insertBefore(mk('staves', '2'), ref);
      const tab = mk('clef'); tab.setAttribute('number', '2'); tab.append(mk('sign', 'TAB'), mk('line', '5'));
      const lastClef = kids(a, 'clef').pop(); a.insertBefore(tab, lastClef.nextSibling);
      const sd = mk('staff-details'); sd.setAttribute('number', '2'); sd.append(mk('staff-lines', '6'));
      accordatura(notes).forEach((t, k) => { const tu = mk('staff-tuning'); tu.setAttribute('line', String(k + 1)); tu.append(mk('tuning-step', STEPS[t % 12])); if ([1, 3, 6, 8, 10].includes(t % 12)) tu.append(mk('tuning-alter', '1')); tu.append(mk('tuning-octave', String(Math.floor(t / 12) - 1))); sd.append(tu); });
      a.insertBefore(sd, tab.nextSibling);
    } else for (const a of kids(m, 'attributes')) for (const cl of kids(a, 'clef')) if (!cl.getAttribute('number')) cl.setAttribute('number', '1');
    let cur = 0, lastOnset = 0; const copie = [];
    for (const el of elems(m)) {
      const n = el.localName;
      if (n === 'attributes') div = +txt(el, 'divisions', div) || div;
      else if (n === 'backup') { cur -= +txt(el, 'duration', 0); copie.push(el.cloneNode(true)); }
      else if (n === 'forward') { cur += +txt(el, 'duration', 0); const f = el.cloneNode(true); for (const s of kids(f, 'staff')) f.removeChild(s); copie.push(f); }
      else if (n === 'note') {
        if (kid(el, 'grace') || kid(el, 'cue')) continue;
        const isChord = !!kid(el, 'chord'), dur = +txt(el, 'duration', 0), onset = isChord ? lastOnset : cur;
        if (!isChord) { lastOnset = cur; cur += dur; }
        const c = doc.createElement('note');
        for (const k of ['chord', 'pitch', 'rest', 'duration']) { const x = kid(el, k); if (x) c.append(x.cloneNode(true)); }
        const voice = mk('voice', String((+txt(el, 'voice', '1') || 1) + 4)); c.append(voice);
        const ty = kid(el, 'type'); if (ty) c.append(ty.cloneNode(true)); for (const d of kids(el, 'dot')) c.append(d.cloneNode(true));
        { const tm = kid(el, 'time-modification'); if (tm) c.append(tm.cloneNode(true)); } // terzine e sestine: senza, la tablatura si disallinea
        const pitch = kid(el, 'pitch');
        if (kid(el, 'rest') || !pitch) { const r = kid(c, 'rest'); if (r) c.setAttribute('print-object', 'no'); c.append(mk('staff', '2')); copie.push(c); continue; }
        const midiW = 12 * ((+txt(pitch, 'octave', 4)) + 1) + STEP[txt(pitch, 'step', 'C')] + (+txt(pitch, 'alter', 0) || 0);
        const key = Math.round(midiW) + '|' + txt(el, 'voice', '1');
        let sf = pos[mi + '|' + Math.round(onset / div * 96) + '|' + Math.round(midiW)];
        const ties = kids(el, 'tie').map(t => t.getAttribute('type'));
        if (!sf && ties.includes('stop')) sf = lastTie[key];
        if (ties.includes('start') && sf) lastTie[key] = sf;
        c.append(mk('stem', 'none'), mk('staff', '2'));
        if (sf && sf.string && sf.fret >= 0) { const no = mk('notations'), te = mk('technical'); te.append(mk('string', String(sf.string)), mk('fret', String(sf.fret))); no.append(te); c.append(no); }
        if (ties.includes('stop')) c.setAttribute('print-object', 'no'); // la nota legata nel TAB non si ripete
        { const no = kid(el, 'notations'), te = no && kid(no, 'technical'); if (te) { for (const x of [...kids(te, 'string'), ...kids(te, 'fret')]) te.removeChild(x); if (!elems(te).length) no.removeChild(te); } } // sul pentagramma niente numeri romani: corda e tasto stanno nel TAB
        copie.push(c);
      }
    }
    if (!copie.some(c => c.localName === 'note')) return;
    const bk = mk('backup'); bk.append(mk('duration', String(cur))); m.append(bk);
    const barlines = kids(m, 'barline').filter(b => (b.getAttribute('location') || 'right') === 'right');
    for (const c of copie) m.insertBefore(c, barlines[0] || null);
    if (barlines[0]) m.insertBefore(bk, copie[0]);
  });
  gruppiIrregolari(doc);
  return new XMLSerializer().serializeToString(doc);
}
/* terzine e sestine: dove c'è time-modification ma manca <tuplet> (sempre nel TAB, a volte nell'originale) il gruppo si ricava dalle durate.
   Senza, chi disegna conta la battuta troppo lunga e le ultime note si ammassano. */
function gruppiIrregolari(doc) {
  const mk = t => doc.createElement(t), TY = { whole: 4, half: 2, quarter: 1, eighth: .5, '16th': .25, '32nd': .125, '64th': .0625 };
  for (const part of kids(doc.documentElement, 'part')) {
    let div = 1;
    for (const m of kids(part, 'measure')) {
      const voci = new Map();
      for (const el of elems(m)) {
        if (el.localName === 'attributes') { const d = +txt(el, 'divisions', 0); if (d) div = d; continue; }
        if (el.localName !== 'note' || kid(el, 'grace') || kid(el, 'chord')) continue;
        const k = txt(el, 'voice', '1') + '|' + txt(el, 'staff', '1'); if (!voci.has(k)) voci.set(k, []); voci.get(k).push(el);
      }
      for (const l of voci.values()) {
        if (l.some(n => { const no = kid(n, 'notations'); return no && kid(no, 'tuplet'); })) continue;
        let g = [], q = 0, mn = 9;
        for (const n of l) {
          const tm = kid(n, 'time-modification'); if (!tm) { g = []; q = 0; mn = 9; continue; }
          g.push(n); q += +txt(n, 'duration', 0) / div; mn = Math.min(mn, TY[txt(n, 'type', 'eighth')] || .5);
          if (q < +txt(tm, 'normal-notes', 2) * mn - .02 || Math.abs(q * 8 - Math.round(q * 8)) > .05) continue;
          if (g.length > 1) [[g[0], 'start'], [g[g.length - 1], 'stop']].forEach(([x, tipo]) => { let no = kid(x, 'notations'); if (!no) { no = mk('notations'); x.append(no); } const t = mk('tuplet'); t.setAttribute('type', tipo); if (tipo === 'start') t.setAttribute('bracket', 'no'); no.insertBefore(t, no.firstChild); });
          g = []; q = 0; mn = 9;
        }
      }
    }
  }
}


/* Giuliani, 120 arpeggi (op. 1): dai dati compatti (2 battute da ripetere, divisions 24, altezze scritte) al MusicXML con la diteggiatura della mano destra */
const GI_LIV = { I: 1, II: 1, III: 2, IVa: 2, IVb: 2, Va: 3, Vb: 3, VIa: 4, VIb: 4, VII: 5 };
const GI_TEMPO = { 1: 72, 2: 63, 3: 56, 4: 50, 5: 44 };
function giuliani(st, fonte) {
  const midiDi = t => { const m = /^([A-G])(#|b)?(-?\d)$/.exec(t); if (!m) throw new Error('nota ' + t); return 12 * (+m[3] + 1) + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) - 12; }; // scritta -> suono reale (un'ottava sotto)
  const posto = m => { let b = null; for (let s = 1; s <= 6; s++) { const f = m - TUNING[s - 1]; if (f >= 0 && f <= 12 && (!b || f < b.f)) b = { s, f }; } return b || { s: 1, f: Math.max(0, m - 64) }; }; // prima posizione: il tasto più basso
  const evs = st.battute.flat(), dita = {}; for (const [i, d] of st.dita || []) (dita[i] = dita[i] || []).push(d);
  const ORD = { p: 0, i: 1, m: 2, a: 3 };
  const seq = evs.map(([nn, dur], i) => {
    const ms = nn.split(/\s+/).filter(Boolean).map(midiDi).sort((a, b) => a - b), usate = new Set();
    const fs = (dita[i] || []).slice().sort((a, b) => ORD[a] - ORD[b]);
    const notes = ms.map((m, k) => { let p = posto(m); if (usate.has(p.s)) { for (let s = 6; s >= 1; s--) { const f = m - TUNING[s - 1]; if (!usate.has(s) && f >= 0 && f <= 12) { p = { s, f }; break; } } } usate.add(p.s); return { midi: m, s: p.s, f: p.f, fing: '', pluck: fs.length === ms.length ? fs[k] : (k === 0 && fs.includes('p') ? 'p' : '') }; });
    return { notes, dur: dur / 24 };
  });
  const lv = GI_LIV[st.livello] || 3, tempo = GI_TEMPO[lv];
  return { id: 'gi-' + String(st.n).padStart(3, '0'), n: st.n, titolo: `Giuliani, arpeggio n. ${st.n}`, autore: 'Mauro Giuliani, op. 1', livello: lv, grado: st.livello, tempo, scopo: `Do e Sol7, mano destra: ${[...new Set((st.dita || []).map(d => d[1]))].join('-') || 'p-i-m-a'}. Livello ${st.livello}. ${fonte || ''}`.trim(),
    get xml() { return this._x || (this._x = xmlFromSeq(this.titolo, seq, { tempo, repeats: [[0, 1]], composer: 'Mauro Giuliani' })); } };
}

const api = { pieces, TUNING, noteName, mtof, parseMusicXML, parseMIDI, unzipFirstXML, playOrder, expand, assignFrets, renderNotes, pluck, click, toEvents, spectro, features, onsets, dtw, analyze, exercises, xmlFromSeq, resample, SR, posizioni, accordo, addTab, accordatura, capoDa, giuliani };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Corde = api;
})(typeof window !== 'undefined' ? window : globalThis);
