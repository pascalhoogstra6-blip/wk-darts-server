// Reservekopie van de gedeelde rekencode (alleen gebruikt als de live app.js niet te laden is). Bijwerken bij elke deploy.
//<srv>
const ROUNDS = [
  { key: 'r1', name: 'Ronde 1', bestOf: 5 },
  { key: 'r2', name: 'Ronde 2', bestOf: 5 },
  { key: 'r3', name: 'Ronde 3', bestOf: 7 },
  { key: 'r4', name: 'Ronde 4', bestOf: 7 },
  { key: 'kf', name: 'Kwartfinale', bestOf: 9 },
  { key: 'hf', name: 'Halve finale', bestOf: 11 },
  { key: 'f',  name: 'Finale', bestOf: 13 }
];
//</srv>
//<srv>
const WIKI_PAGE = '2027_PDC_World_Darts_Championship';
const WIKI_START_YEAR = 2026;
const SYNC_EVERY_MS = 3 * 60 * 1000;
// ---- WIKI-PARSER (wordt letterlijk in index.html gezet) ----
const WIKI_MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
const WIKI_ROUNDS = { '1': 'r1', '2': 'r2', '3': 'r3', '4': 'r4', '5': 'kf', 'qf': 'kf', '6': 'hf', 'sf': 'hf', '7': 'f', 'f': 'f', 'final': 'f' };

function wikiClean(cell) {
  let s = String(cell || '');
  s = s.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  s = s.replace(/^\s*(?:(?:rowspan|colspan|style|class|align)\s*=\s*"?[^|"]*"?\s*)+\|/i, '');
  s = s.replace(/\{\{\s*(?:PDCFlag|flagathlete|flag athlete)\s*\|\s*([^|}]+)[^}]*\}\}/gi, '$1');
  s = s.replace(/\{\{\s*(?:flagicon|flag|nowrap)\s*\|[^}]*\}\}/gi, '');
  s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1');
  s = s.replace(/'''?/g, '').replace(/&nbsp;/g, ' ');
  return s.trim();
}
function wikiName(cell) {
  let s = wikiClean(cell);
  s = s.replace(/\{\{[^}]*\}\}/g, '').replace(/\(\s*\d+\s*\)/g, '').replace(/\s+\d{2,3}(?:\.\d+)?\s*$/, '');
  s = s.replace(/\s*\(darts player\)\s*/i, ' ').replace(/\s+/g, ' ').trim();
  return s;
}
function wikiPair(cell) {
  const raw = String(cell || '');
  let m = raw.match(/\{\{\s*dart score\s*\|\s*(\d+)\s*\|\s*(\d+)/i);
  if (m) return [Number(m[1]), Number(m[2])];
  const c = wikiClean(raw).replace(/\{\{[^}]*\}\}/g, '');
  m = c.match(/^(\d{1,2})\s*[–—\-:]\s*(\d{1,2})$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}
function wikiBold(cell) { return /'''/.test(String(cell || '')); }

// Leest de sectie "Schedule" en geeft een lijst wedstrijden terug.
function parseWikiSchedule(text, startYear) {
  const i = text.search(/==\s*Schedule\s*==/i);
  if (i < 0) return [];
  const rest = text.slice(i + 10);
  const end = rest.search(/\n==[^=]/);
  const sch = end >= 0 ? rest.slice(0, end) : rest;
  const out = [];
  let day = null, time = null, round = null;
  for (const line of sch.split('\n')) {
    const dm = line.match(/title\s*=\s*(?:[A-Za-z]+,\s*)?(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?/);
    if (dm && WIKI_MONTHS[dm[2].toLowerCase()] !== undefined) {
      const mo = WIKI_MONTHS[dm[2].toLowerCase()];
      const yr = dm[3] ? Number(dm[3]) : (mo >= 6 ? startYear : startYear + 1);
      day = { y: yr, m: mo, d: Number(dm[1]) };
      continue;
    }
    const tm = line.match(/session\s*\((\d{1,2}):(\d{2})/i);
    if (tm) { time = { h: Number(tm[1]), mi: Number(tm[2]) }; continue; }
    if (!/^\|(?![-}+])/.test(line) || !line.includes('||') || !day || !time) continue;
    const cells = line.replace(/^\|\s*/, '').split('||');
    const no = Number((wikiClean(cells[0]).match(/^\d+/) || [])[0]);
    if (!no) continue;
    let k = 1;
    const maybeRound = wikiClean(cells[1]).toLowerCase().replace(/round|\s/g, '');
    if (/rowspan/i.test(cells[1]) || WIKI_ROUNDS[maybeRound]) {
      if (WIKI_ROUNDS[maybeRound]) round = WIKI_ROUNDS[maybeRound];
      k = 2;
    }
    if (cells.length < k + 3 || !round) continue;
    const p1 = wikiName(cells[k]), p2 = wikiName(cells[k + 2]);
    if (!p1 || !p2 || /winner|loser|tbd|tba|^\?/i.test(p1 + ' ' + p2)) continue;
    const score = wikiPair(cells[k + 1]);
    let w1 = 0, w2 = 0, played = 0, legs = null;
    for (const c of cells.slice(k + 3)) {
      const p = wikiPair(c);
      if (!p) continue;
      played++;
      // Alleen een afgeronde set telt (first to 3 legs); een lopende set niet (die legs tonen we apart)
      if (p[0] !== p[1] && Math.max(p[0], p[1]) >= 3) { if (p[0] > p[1]) w1++; else w2++; legs = null; } else legs = p;
    }
    const start = new Date(Date.UTC(day.y, day.m, day.d, time.h, time.mi)).toISOString();
    out.push({ no, roundKey: round, p1, p2, start, score, sets: [w1, w2], played, legs, bold1: wikiBold(cells[k]), bold2: wikiBold(cells[k + 2]) });
  }
  return out;
}

//</srv>
//<srv>
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
const roundInfo = (key) => ROUNDS.find((r) => r.key === key);
const roundOrder = (key) => { const i = ROUNDS.findIndex((r) => r.key === key); return i < 0 ? 99 : i; };
const firstTo = (m) => Math.ceil((Number(m.bestOf) || 5) / 2);
const startMs = (m) => { const t = Date.parse(m.start); return Number.isFinite(t) ? t : Infinity; };
const outcome = (a, b) => (a > b ? 1 : b > a ? 2 : 0);
// Verwachte starttijd per wedstrijd (app én server: slot en aftelklok). Wikipedia geeft alleen de sessiestart;
// de wedstrijden van een sessie worden op nummer na elkaar gespeeld. Schuift mee met de echte loop:
// vorige klaar → volgende begint nu (op slot); vorige bezig → einde geschat uit de setstand.
const EXP_SET_MS = 12 * 60000, EXP_GAP_MS = 5 * 60000;
const LOCK_MARGIN_MS = 15 * 60000; // invullen kan tot een kwartier voor de verwachte start
function expStarts(list, now) {
  const groups = {}, out = {};
  for (const m of list) { const t = startMs(m); if (Number.isFinite(t)) (groups[t] = groups[t] || []).push(m); }
  for (const [tk, g] of Object.entries(groups)) {
    const t = Number(tk);
    g.sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999));
    let cursor = t;
    g.forEach((m, i) => {
      const exp = i === 0 ? t : cursor;
      out[m.id] = exp;
      const bo = Number(m.bestOf) || 5, ft = Math.ceil(bo / 2);
      const s1 = Number(m.s1) || 0, s2 = Number(m.s2) || 0;
      const end = exp + bo * EXP_SET_MS + (i === 0 ? EXP_GAP_MS : 0);
      const done = m.status === 'finished' || (m.status === 'live' && s1 !== s2 && Math.max(s1, s2) >= ft);
      if (done) {
        const pf = m.pendingFin && Number(m.pendingFin.at);
        cursor = Number.isFinite(pf) && pf > exp ? pf : Math.min(end, now);
      } else if (m.status === 'live') {
        const hi = Math.max(s1, s2), lo = Math.min(s1, s2);
        cursor = Math.max(end, now + Math.max(1, (ft - hi) + (ft - lo) / 2) * EXP_SET_MS);
      } else cursor = end;
    });
  }
  return out;
}
//</srv>
//<srv>
// Naamsleutel voor vergelijken (niet voor document-id's): Białecki = Bialecki, aliassen samen
const NAME_ALIAS = { 'sebastian-bialecki': 'sebastian-bialecki', 'william-oconnor': 'william-o-connor', 'mal-cuming': 'mal-cuming', 'mel-cuming': 'mal-cuming', 'jose-marquez': 'jose-marques' };
const nkey = (n) => {
  const k = slug(String(n || '').replace(/ł/g, 'l').replace(/Ł/g, 'L').replace(/ø/g, 'o').replace(/Ø/g, 'O').replace(/đ/g, 'd').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/[’']/g, ''));
  return NAME_ALIAS[k] || k;
};
const pairKey = (rk, a, b) => rk + ':' + [nkey(a), nkey(b)].sort().join('|');
//</srv>
//<srv>
function parseWikiBracket(text) {
  const out = [];
  const blocks = String(text).match(/\{\{#invoke:bracket\|16TeamBracket[\s\S]*?\n\}\}/g) || [];
  for (const blk of blocks) {
    for (const m of blk.matchAll(/RD1-team\d+\s*=\s*([^\n]*)/g)) {
      const cell = m[1].split(/\|\s*RD\d/)[0];
      const pdc = cell.match(/\{\{PDCFlag([^}]*)\}\}/);
      if (pdc) {
        const txt = pdc[1].match(/txt=([^|}]+)/);
        const pos = pdc[1].split('|').map((x) => x.trim()).filter((x) => x && !x.includes('='));
        out.push(wikiName(txt ? txt[1].trim() : pos[0] || ''));
      } else out.push(wikiName(cell.replace(/\{\{[^}]*\}\}/g, '')));
    }
  }
  return out.length === 128 && out.every(Boolean) ? out : null;
}
//</srv>
//<srv>
function wikiToMatch(w) {
  const ri = roundInfo(w.roundKey);
  const bestOf = ri ? ri.bestOf : 5;
  const ft = Math.ceil(bestOf / 2);
  let [s1, s2] = w.score || [0, 0];
  // Sets-telling alleen gebruiken als de stand-cel leeg is; de stand-cel is leidend
  if (!w.score) [s1, s2] = w.sets;
  s1 = Math.min(s1, ft); s2 = Math.min(s2, ft);
  const done = (s1 === ft || s2 === ft) && s1 !== s2;
  const status = done ? 'finished' : (s1 + s2 > 0 || w.played > 0) ? 'live' : 'upcoming';
  return { roundKey: w.roundKey, round: ri ? ri.name : w.roundKey, bestOf, p1: w.p1, p2: w.p2, start: w.start, status, s1, s2, order: w.no };
}

// Pure sync-stap (zelfde code in de app en op de server): Wikipedia-lijst + huidige wedstrijden
// → nieuwe documenten, wijzigingen en darterstatus. `existing` = genormaliseerde wedstrijden.
function computeSync(list, existing, manualMap, now) {
  const byPair = {};
  existing.forEach((m) => { byPair[pairKey(m.roundKey, m.p1, m.p2)] = m; });
  const creates = [], updates = [], darterState = {};
  for (const w of list) {
    const n = wikiToMatch(w);
    const ex = byPair[pairKey(n.roundKey, n.p1, n.p2)];
    if (!ex) {
      const id = `${n.roundKey}-${slug(n.p1)}-${slug(n.p2)}`;
      const nd = { ...n, src: 'wiki' };
      if (nd.status === 'finished') { nd.status = 'live'; nd.pendingFin = { s1: n.s1, s2: n.s2, at: now }; n.status = 'live'; }
      creates.push({ id, data: nd });
    } else if (manualMap[ex.id]) {
      // Handmatig door beheer: Wikipedia laat deze wedstrijd (en de darterstatus) met rust
      for (const p of [ex.p1, ex.p2]) darterState[slug(p)] = darterState[slug(p)] || { name: p, active: true };
      if (ex.status === 'finished') { const lo = ex.s1 > ex.s2 || ex.wo === 1 ? ex.p2 : ex.p1; darterState[slug(lo)] = { name: lo, active: false }; }
      continue;
    } else {
      const flip = nkey(ex.p1) !== nkey(n.p1);
      const want = { start: n.start, status: n.status, s1: flip ? n.s2 : n.s1, s2: flip ? n.s1 : n.s2, bestOf: n.bestOf };
      if (ex.status !== 'finished') {
        if (ex.status === 'live' && want.status === 'upcoming') { delete want.status; delete want.s1; delete want.s2; }
        // Lagere stand = correctie op Wikipedia: overnemen. Alleen een terugval naar 0-0 negeren (halve bewerking).
        if (want.s1 !== undefined && want.s1 + want.s2 === 0 && (ex.s1 || 0) + (ex.s2 || 0) > 0) { delete want.s1; delete want.s2; if (want.status === 'finished') delete want.status; }
        // Eindstand pas definitief als Wikipedia hem 5 minuten lang hetzelfde laat staan (tegen vandalisme)
        if (want.status === 'finished') {
          const pf = ex.pendingFin;
          const same = pf && pf.s1 === want.s1 && pf.s2 === want.s2;
          if (!(same && now - Number(pf.at) >= 5 * 60 * 1000)) {
            want.status = 'live';
            if (!same) want.pendingFin = { s1: want.s1, s2: want.s2, at: now };
          }
        }
        const upd = {};
        for (const k of Object.keys(want)) if (k === 'pendingFin' || String(ex[k]) !== String(want[k])) upd[k] = want[k];
        if (Object.keys(upd).length) updates.push({ id: ex.id, upd });
        if (upd.status === 'finished') n.status = 'finished'; else if (n.status === 'finished') n.status = 'live';
      }
    }
    for (const p of [n.p1, n.p2]) if (!(slug(p) in darterState)) darterState[slug(p)] = { name: p, active: true };
    if (n.status === 'finished' || (ex && ex.status === 'finished')) {
      const e = ex && ex.status === 'finished' ? ex : n;
      const loser = e.s1 > e.s2 || e.wo === 1 ? e.p2 : e.p1;
      darterState[slug(loser)] = { name: loser, active: false };
    }
  }
  // Vrijloting/schorsing: komt de tegenstander in een latere ronde voor, dan is deze speler eruit
  const lastRound = {};
  list.forEach((w) => [w.p1, w.p2].forEach((p) => { lastRound[slug(p)] = Math.max(lastRound[slug(p)] ?? -1, roundOrder(w.roundKey)); }));
  list.forEach((w) => {
    const r = roundOrder(w.roundKey);
    if (lastRound[slug(w.p1)] > r && lastRound[slug(w.p2)] === r) darterState[slug(w.p2)] = { name: w.p2, active: false };
    if (lastRound[slug(w.p2)] > r && lastRound[slug(w.p1)] === r) darterState[slug(w.p1)] = { name: w.p1, active: false };
  });
  return { creates, updates, darterState };
}
//</srv>
