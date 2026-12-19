/* Analisi in un worker, per non bloccare la pagina. */
importScripts('core.js');
self.onmessage = e => {
  const { score, audio, sr, opts } = e.data;
  try { self.postMessage({ ok: true, result: Corde.analyze(score, audio, sr, opts) }); }
  catch (err) { self.postMessage({ ok: false, error: String(err && err.message || err) }); }
};
