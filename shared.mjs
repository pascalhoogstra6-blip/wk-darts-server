// Haalt de gedeelde rekencode (//<srv> … //</srv>) uit de live app, zodat server en app altijd gelijk rekenen.
export async function loadShared(source) {
  const grab = (t) => [...String(t || '').matchAll(/\/\/<srv>\n([\s\S]*?)\/\/<\/srv>/g)].map((m) => m[1]);
  let parts = source ? grab(source) : [];
  // Live app.js ophalen (3 pogingen); lukt dat niet, dan de reservekopie in de repo (shared-fallback.js)
  for (let i = 0; !source && parts.length < 6 && i < 3; i++) {
    try {
      const r = await fetch('https://www.pascalhoogstra.nl/WK-Darts/app.js?t=' + Date.now(), { signal: AbortSignal.timeout(15000) });
      if (r.ok) parts = grab(await r.text());
    } catch (e) { console.error('app.js ophalen mislukt:', e.message || e); }
    if (parts.length < 6) await new Promise((res) => setTimeout(res, 5000));
  }
  if (parts.length < 6) {
    try {
      const { readFileSync } = await import('node:fs');
      parts = grab(readFileSync(new URL('./shared-fallback.js', import.meta.url), 'utf8'));
      console.error('reservekopie van de rekencode gebruikt');
    } catch {}
  }
  if (parts.length < 6) throw new Error('Gedeelde code niet gevonden in app.js (' + parts.length + ' blokken)');
  const names = ['ROUNDS', 'WIKI_PAGE', 'WIKI_START_YEAR', 'parseWikiSchedule', 'parseWikiBracket', 'wikiToMatch', 'computeSync', 'slug', 'nkey', 'firstTo', 'startMs', 'roundInfo'];
  // eslint-disable-next-line no-new-func
  // expStarts is nieuwer: ontbreekt hij (oude reservekopie), dan null in plaats van een fout
  return new Function(parts.join('\n') + `\nreturn { ${names.join(', ')}, expStarts: typeof expStarts === 'function' ? expStarts : null };`)();
}
