/* CHE BRANO STAI SUONANDO? Due pezzi.
   1) LO SCRIBA (figlio dell'orecchio e della mano, 1/1/2027): dalle note che l'orecchio crede di sentire sceglie quelle da scrivere. Una rete minuscola, 18 indizi per nota.
   2) LA RICERCA: le ultime 24 note scritte si confrontano con ogni punto di ogni spartito; si possono saltare o aggiungere note.
   Carica solo se il primo stacca il secondo di STACCO: regola scelta sulla scuola e provata una volta sola all'esame (29 su 32 giusti, 0 sbagliati). */
(function (fuori) {
  const P = {"W":[[1.5082,0.4175,1.2877,0.8691,-1.4919,1.3477,-0.6976,1.4089,0.3542,-0.0211,-1.4791,1.446,-1.4801,-1.3032,-1.2635,-1.5503],[0.2896,-0.4148,0.1894,0.2402,-0.1138,0.5238,-0.1725,0.5013,-0.0814,-0.015,-0.2455,0.2367,-0.1569,-0.0127,-0.1456,-0.2328],[-0.4103,0.4633,-0.1886,-0.0706,0.3742,-0.3144,-0.2036,0.4084,-0.228,1.9436,0.7867,0.0889,-0.1046,0.2782,0.5381,0.9052],[1.3234,0.3439,0.894,0.4549,-1.0393,0.8687,-1.1155,1.0329,0.9937,1.0676,-1.0423,0.3039,-1.1176,-0.8864,-0.2753,-1.0344],[0.0687,-0.5834,-0.0402,-0.0338,0.113,-0.4142,-0.1253,-0.2763,-0.0524,-0.0712,0.1806,-1.1444,0.3091,0.5815,0.4124,0.1333],[-0.0883,-0.6825,0.1008,0.0147,-0.3752,0.0883,0.1832,0.15,-0.202,0.088,-0.0329,0.2262,0.4141,-0.1381,-0.0417,0.0649],[-0.0448,-0.2179,-0.1655,-0.2283,0.2407,0.1874,0.0889,-0.0658,-0.0793,0.1866,0.0949,0.4557,0.1948,-0.0259,-0.3503,0.092],[-0.1837,0.2795,-0.2816,0.11,0.4331,0.5199,0.1169,-0.1793,-0.737,0.1502,0.2659,0.0003,-0.5531,-0.1403,-0.0581,0.3593],[-0.059,0.866,-0.149,-0.3597,0.1448,-0.5683,-0.5328,0.4873,-0.4891,1.2333,-0.0011,0.3928,-0.1858,0.1183,0.5151,0.1729],[0.1343,-0.6779,-0.2562,0.1283,-0.0109,0.7074,-0.0926,-0.4639,-0.3812,-0.2533,0.1771,-0.5906,-0.0428,0.3231,-0.0616,-0.2763],[0.0281,0.0899,0.0645,0.0509,-0.248,-0.0506,-0.3626,0.133,-0.7855,0.4853,-0.1468,0.5551,0.0,0.1981,-0.0583,-0.2986],[-0.0708,0.2015,-0.0745,-0.0039,-0.0789,-0.1864,0.2693,-0.1101,0.6706,0.486,0.0527,0.0526,-0.2647,0.2753,0.2917,0.0182],[0.3765,-0.6477,-0.0811,-0.2973,-0.0174,-0.2516,-0.236,0.7028,-0.5774,0.1755,-0.2817,0.5839,0.392,0.132,0.508,-0.174],[-0.2878,0.0579,0.0013,0.5781,0.0649,0.0974,0.1436,-0.4896,0.3792,-0.171,0.07,0.3056,0.1642,-0.1851,-0.3517,0.0933],[-0.2823,0.1791,0.0841,-0.2619,0.1709,-0.4195,-0.068,0.161,-0.0666,0.0532,-0.0972,0.0655,0.173,-0.1757,-0.3057,0.0244],[0.1897,-0.304,0.0863,-0.3536,0.3171,-0.4603,-0.0714,0.5796,-0.1042,-0.2836,-0.1958,0.6706,0.1535,-0.2361,-0.0569,0.0076],[-0.3112,0.1964,-0.3237,-0.129,0.2476,-0.1688,0.0135,-0.4778,-0.4803,0.8216,0.2748,-0.0913,-0.0088,0.2829,0.3085,0.3329],[-1.1609,-0.5207,-0.9991,-0.5916,0.9325,-1.163,0.2218,-0.6985,0.393,0.7727,1.0245,-1.7967,0.1471,1.0344,1.0883,1.0197]],"c":[-0.8729,-0.8769,-0.847,-0.5362,0.9511,-0.5015,0.774,-0.8244,-0.8623,-0.5192,1.0691,-0.0214,0.8041,0.6052,0.5753,0.8719],"v":[-0.979,-1.0245,-0.6979,-0.4229,0.7356,-0.9376,0.5066,-0.9263,-0.8897,-1.0467,0.7574,-1.0217,0.6738,0.6708,0.6071,0.8895],"u":[19.5937,-0.0387,-0.1652,-0.4018,-0.1068,-0.0406,-0.0016,-0.3009,-0.4578,-0.0227,-0.0843,-0.0778,0.188,-0.1657,0.0512,0.3591,0.0012,0.3907],"k":-9.7803};
  const H = P.c.length;
  /* gesti: [[secondo, {nota: probabilità}], ...] → per ogni gesto le note da scrivere */
  function scrivi(G) {
    const ult = {}, out = [];
    G.forEach(([t, q], i) => {
      const pr = i ? G[i - 1] : [t - 9, {}], doo = G[i + 1] || [t + 9, {}], ks = Object.keys(q).map(Number), r = ks.map(k => q[k]).sort((a, b) => b - a), mx = r[0] || 0, forti = r.filter(z => z > .5).length / 5, o = [];
      const g = (d, k) => d[k] || 0;
      for (const m of ks) {
        const v = q[m]; if (!(v > .08)) continue; const d = t - (ult[m] == null ? t - 9 : ult[m]);
        const x = [v, mx, Math.min(5, r.indexOf(v)) / 5, g(pr[1], m), g(doo[1], m), +(d < .4), +(d < 1.5), Math.min(d, 4) / 4, g(q, m - 12), g(q, m + 12), g(q, m - 19), g(q, m - 24), forti, +(t - pr[0] < .25), +(doo[0] - t < .25), (m - 62) / 12, Math.max(g(q, m - 1), g(q, m + 1)), g(pr[1], m) - v];
        let s = P.k; for (let a = 0; a < 18; a++) s += x[a] * P.u[a];
        for (let h = 0; h < H; h++) { let z = P.c[h]; for (let a = 0; a < 18; a++) z += x[a] * P.W[a][h]; s += Math.tanh(z) * P.v[h]; }
        if (s > 0) o.push(m);
      }
      for (const m of ks) if (q[m] > .5) ult[m] = t;
      out.push(o);
    });
    return out;
  }
  const SALTA = .7, EXTRA = .8, FALSA = 1.1, MANCA = .35, STACCO = 7, MINIMO = .3, FINESTRA = 24;
  class Archivio {
    /* l: [{id, titolo, capo, g: [[note midi], ...]}]; con il capotasto si prova anche la versione suonata senza */
    constructor(l) {
      this.v = []; const on = [], go = []; let n = 0;
      for (const b of l) for (const giu of b.capo ? [0, b.capo] : [0]) { this.v.push({ b, giu, da: go.length, n: b.g.length }); for (const z of b.g) { go.push(n); const u = [...new Set(z)]; for (const m of u) on.push(m - giu); n += u.length; } }
      go.push(n); this.note = Int16Array.from(on); this.go = Int32Array.from(go);
      const f = new Float64Array(128); for (const m of on) if (m >= 0 && m < 128) f[m]++; let tot = 0, s = 0; for (const x of f) tot += x;
      const r = Float64Array.from(f, x => Math.log((tot + 50) / (x + 1))); for (let m = 0; m < 128; m++) s += r[m] * f[m]; this.raro = r.map(x => x / (s / tot)); // una nota rara dice più di una comune
    }
    /* S: note scritte, gesto per gesto → i brani in ordine, con il punto raggiunto */
    cerca(S) {
      const N = this.go.length - 1; let D = new Float64Array(N), E = new Float64Array(N); const w = new Float64Array(160);
      for (const q of S) {
        w.fill(0); for (const m of q) w[m] = this.raro[m]; const L = q.length;
        for (const v of this.v) for (let j = 0; j < v.n; j++) {
          const i = v.da + j, a = this.go[i], b = this.go[i + 1]; let k = 0, h = 0; for (let z = a; z < b; z++) { const y = w[this.note[z]]; if (y) { k++; h += y; } }
          const m = h - FALSA * (L - k) - MANCA * (b - a - k);
          let p = j > 0 ? D[i - 1] : 0, x = (j > 1 ? D[i - 2] : 0) - SALTA; if (x > p) p = x; x = (j > 2 ? D[i - 3] : 0) - 2 * SALTA; if (x > p) p = x;
          E[i] = Math.max(p + m, D[i] - EXTRA);
        }
        const t = D; D = E; E = t;
      }
      const o = new Map(); for (const v of this.v) { let b = -1e9, j = 0; for (let k = 0; k < v.n; k++) if (D[v.da + k] > b) { b = D[v.da + k]; j = k; } for (let k = 0; k < j; k++) if (D[v.da + k] >= b - 1) { j = k; break; } b /= S.length; const p = o.get(v.b.id); if (!p || b > p.punti) o.set(v.b.id, { b: v.b, giu: v.giu, punti: b, posto: j }); }
      return [...o.values()].sort((a, b) => b.punti - a.punti);
    }
  }
  const stesso = (a, b) => a.startsWith(b) || b.startsWith(a);
  class Riconosci {
    constructor(archivio) { this.a = archivio; this.G = []; this.visti = 0; this.no = new Set(); this.lista = []; this.meglio = []; this.stacco = -1; }
    /* una nota appena nata; ritorna il brano quando è sicuro, altrimenti null. Giudica un gesto solo quando è arrivato il successivo */
    senti(e) {
      const u = this.G[this.G.length - 1]; if (u && e.t - u[0] < .08) { for (const k in e.q) u[1][k] = Math.max(u[1][k] || 0, e.q[k]); return null; }
      if (u && e.t - u[0] > 12) { this.G = []; this.visti = 0; } // pausa lunga: si ricomincia
      this.G.push([e.t, { ...e.q }]); if (this.G.length > 60) this.G.shift();
      return this.decidi(scrivi(this.G).slice(0, -1).filter(x => x.length));
    }
    decidi(S) {
      this.visti = S.length; if (S.length < 5) return null; S = S.slice(-FINESTRA); this.ultime = S;
      const l = this.lista = this.a.cerca(S).filter(x => !this.no.has(x.b.id)), p = l[0], s = p && l.find(x => !stesso(x.b.titolo, p.b.titolo));
      if (p && p.punti >= MINIMO) { const st = s ? (p.punti - s.punti) * S.length : 9; if (st > this.stacco) { this.stacco = st; this.meglio = l.filter(x => x.punti >= MINIMO).slice(0, 3); } } // il momento in cui ero più convinto
      return p && p.punti >= MINIMO && (!s || (p.punti - s.punti) * S.length >= STACCO) ? p : null;
    }
    forse() { const l = this.lista.filter(x => x.punti >= MINIMO).slice(0, 3); return this.stacco >= 2 || !l.length ? this.meglio : l; }
  }
  Object.assign(fuori, { Riconosci, Archivio, scriviNote: scrivi });
})(typeof module !== 'undefined' ? module.exports : window);
