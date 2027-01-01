/* Rifà libreria/note.json: le note di ogni spartito pubblico, gesto per gesto, per riconoscere il brano. Va rilanciato quando si aggiungono spartiti: node strumenti/note.js. */
const fs = require('fs'), path = require('path'), R = path.join(__dirname, '..') + '/', C = require(R + 'core.js');
const X = require('./xml.js').DOMParser;
const gesti = xml => { const g = []; let q = null; for (const n of C.expand(C.parseMusicXML(xml, X), true).notes) { if (q != null && Math.abs(q - n.startQ) < 1e-6) g[g.length - 1].push(n.midi); else { g.push([n.midi]); q = n.startQ; } } return g; };
const o = [], metti = (id, titolo, xml) => { try { o.push({ id, titolo, g: gesti(xml) }); } catch (e) { console.error(id, e.message); } };
C.pieces().forEach(p => metti(p.id, p.titolo, p.xml)); C.exercises().forEach(p => metti(p.id, p.titolo, p.xml));
JSON.parse(fs.readFileSync(R + 'libreria/indice.json')).forEach(e => metti(e.id, e.titolo, fs.readFileSync(R + 'libreria/' + e.file, 'utf8')));
JSON.parse(fs.readFileSync(R + 'libreria/giuliani120.json')).studi.forEach(s => { const e = C.giuliani(s, ''); metti(e.id, e.titolo, e.xml); });
module.exports = { gesti, o }; if (require.main === module) { fs.writeFileSync(R + 'libreria/note.json', JSON.stringify(o)); console.log(o.length, 'spartiti'); }
