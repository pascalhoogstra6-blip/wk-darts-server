// Haalt de gedeelde rekencode (//<srv> … //</srv>) uit de live app, zodat server en app altijd gelijk rekenen.
export async function loadShared(source) {
  const src = source || await (await fetch('https://www.pascalhoogstra.nl/WK-Darts/app.js?t=' + Date.now())).text();
  const parts = [...src.matchAll(/\/\/<srv>\n([\s\S]*?)\/\/<\/srv>/g)].map((m) => m[1]);
  if (parts.length < 6) throw new Error('Gedeelde code niet gevonden in app.js (' + parts.length + ' blokken)');
  const names = ['ROUNDS', 'WIKI_PAGE', 'WIKI_START_YEAR', 'parseWikiSchedule', 'parseWikiBracket', 'wikiToMatch', 'computeSync', 'slug', 'nkey', 'firstTo', 'startMs', 'roundInfo'];
  // eslint-disable-next-line no-new-func
  return new Function(parts.join('\n') + `\nreturn { ${names.join(', ')} };`)();
}
