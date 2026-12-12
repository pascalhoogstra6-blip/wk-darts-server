// WK Darts Poule – server-taak (draait gratis in GitHub Actions, elke 5 minuten, met ~1 minuut-rondes).
// 1. Haalt uitslagen van Wikipedia en werkt public/matches bij (één document voor alle wedstrijden).
// 2. Houdt settings/locked bij (begonnen wedstrijden; de Firestore-regels blokkeren daarop).
// 3. Bundelt deelnemers in shards (public/s0..s15): naam, mini-foto en alléén voorspellingen van
//    begonnen wedstrijden. De app leest dan ~20 documenten in plaats van 1.000+.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { loadShared } from './shared.mjs';

const SHARDS = 8;                                       // ±125 deelnemers per bundel bij 1000 man (minder leesbeurten per aftrap)
const HEARTBEAT_MS = 60 * 60 * 1000;                    // zonder wijzigingen 1× per uur een teken van leven
const hash = (o) => createHash('sha1').update(JSON.stringify(o)).digest('base64url').slice(0, 10);
const ROUNDS_PER_RUN = Number(process.env.ROUNDS || 4); // 4 rondes × 60 s ≈ 4 min
const FULL_EVERY_MS = 6 * 60 * 60 * 1000;
const BONUS_DEADLINE = Date.UTC(2026, 11, 11, 19);      // zelfde vaste tijd als bonusOpen() in de regels (20:00 NL)               // veiligheidsnet: alles opnieuw opbouwen

const sa = JSON.parse(process.env.FIREBASE_SA || '{}');
if (!sa.project_id) throw new Error('Secret FIREBASE_SA ontbreekt of is ongeldig.');
initializeApp({ credential: cert(sa) });
const db = getFirestore();

const api = await loadShared();
const pubRef = db.doc('public/matches');
const stateRef = db.doc('server/state');
const lockRef = db.doc('settings/locked');

const shardOf = (uid) => { let h = 0; for (const c of uid) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 's' + (h % SHARDS); };
const startMs = (m) => { const t = Date.parse(m.start); return Number.isFinite(t) ? t : Infinity; };
// Slot op de verwachte starttijd (expStarts uit de app); zonder die functie op de sessiestart
const LOCK_MARGIN_MS = 15 * 60000; // zelfde als in de app: invullen tot een kwartier voor de verwachte start
const isLocked = (m, now, exp) => m.status !== 'upcoming' || now >= ((exp && exp[m.id]) ?? startMs(m)) - LOCK_MARGIN_MS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function norm(id, d) {
  const ri = api.roundInfo(d.roundKey || 'r1');
  return {
    id, roundKey: d.roundKey || 'r1', round: d.round || (ri ? ri.name : 'Ronde'), bestOf: Number(d.bestOf) || (ri ? ri.bestOf : 5),
    p1: d.p1 || 'Speler 1', p2: d.p2 || 'Speler 2', start: d.start || '', status: ['upcoming', 'live', 'finished'].includes(d.status) ? d.status : 'upcoming',
    s1: Number(d.s1) || 0, s2: Number(d.s2) || 0, wo: d.wo === 1 || d.wo === 2 ? d.wo : 0, pendingFin: d.pendingFin || null,
    order: Number(d.order) || 0, manual: d.manual === true, createdAt: d.createdAt && d.createdAt.seconds ? d.createdAt.seconds : Number(d.createdAt) || 0
  };
}

async function fetchWiki() {
  const url = 'https://en.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2&prop=wikitext&page=' + encodeURIComponent(api.WIKI_PAGE);
  const r = await fetch(url, { headers: { 'User-Agent': 'wk-darts-poule-sync/1.0 (hobbyproject)' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('Wikipedia gaf ' + r.status);
  const j = await r.json();
  if (!j.parse) throw new Error('Pagina niet gevonden');
  return j.parse.wikitext;
}

// ---- Stap 1: wedstrijden ----
async function syncMatches() {
  const text = await fetchWiki();
  const list = api.parseWikiSchedule(text, api.WIKI_START_YEAR);
  if (!list.length) throw new Error('Geen wedstrijden gevonden op Wikipedia');
  const bracket = api.parseWikiBracket(text);
  const now = Date.now();
  let mirror = null, summary = '';
  const answers = ((await db.doc('settings/bonus').get()).data()) || {};
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(pubRef);
    let cur = snap.exists ? snap.data() : null;
    if (!cur) {
      // Eerste keer: overnemen uit de losse documenten (eenmalig ±250 reads)
      const [ms, ds] = await Promise.all([db.collection('matches').get(), db.collection('darters').get()]);
      cur = { list: ms.docs.map((d) => norm(d.id, d.data())), darters: Object.fromEntries(ds.docs.map((d) => [d.id, { name: d.data().name || d.id, active: d.data().active !== false }])) };
      log('bootstrap', cur.list.length, 'wedstrijden');
    }
    const existing = (cur.list || []).map((m) => norm(m.id, m));
    const manualMap = Object.fromEntries(existing.filter((m) => m.manual).map((m) => [m.id, true]));
    const { creates, updates, darterState } = api.computeSync(list, existing, manualMap, now);
    const byId = Object.fromEntries(existing.map((m) => [m.id, m]));
    for (const c of creates) byId[c.id] = norm(c.id, { ...c.data, createdAt: Math.floor(now / 1000) });
    for (const u of updates) Object.assign(byId[u.id], u.upd);
    const darters = { ...(cur.darters || {}) };
    let dch = 0;
    for (const [id, d] of Object.entries(darterState)) if (!darters[id] || darters[id].active !== d.active) { darters[id] = d; dch++; }
    const newList = Object.values(byId).sort((a, b) => (startMs(a) - startMs(b)) || (a.order - b.order));
    // Alleen schrijven bij echte wijzigingen: elke schrijfactie kost iedere open app een read.
    // Live set-standen haalt de app zelf van Wikipedia; die schrijven we hooguit elke 15 minuten mee.
    const important = !snap.exists || creates.length || dch || updates.some((u) => ['status', 'start', 'bestOf', 'pendingFin'].some((k) => k in u.upd))
      || (bracket && JSON.stringify(bracket) !== JSON.stringify(cur.bracket || null))
      || JSON.stringify(answers) !== JSON.stringify(cur.answers || {});
    const age = now - Number(cur.syncAt || 0);
    const write = important || (updates.length && age > 15 * 60 * 1000) || age > HEARTBEAT_MS;
    summary = `${creates.length} nieuw, ${updates.length} gewijzigd, ${dch} darters${write ? '' : ' (niet geschreven)'}`;
    if (write) {
      tx.set(pubRef, { list: newList, darters, bracket: bracket || cur.bracket || null, answers, locked: cur.locked || [], syncAt: now, err: null, shardVer: cur.shardVer || {}, shards: SHARDS }, { merge: false });
    } else {
      // Niet geschreven: de volgende ronde rekent opnieuw vanaf het opgeslagen document
      mirror = { creates: [], updates: [], list: newList, skipped: true };
      return;
    }
    mirror = { creates, updates, darterState: dch ? darters : null, list: newList };
  });
  // Spiegel naar de losse documenten (oudere app-versies en Beheer)
  if (!mirror.skipped && (mirror.creates.length || mirror.updates.length)) {
    const b = db.batch();
    for (const c of mirror.creates) b.set(db.doc('matches/' + c.id), { ...c.data, createdAt: FieldValue.serverTimestamp() });
    for (const u of mirror.updates) b.set(db.doc('matches/' + u.id), u.upd, { merge: true });
    await b.commit();
  }
  log('wedstrijden:', summary);
  return mirror.list;
}

// ---- Stap 2: begonnen wedstrijden vastzetten ----
// Alleen de server bepaalt wat dicht is, op zijn eigen klok (id's die iemand anders toevoegde tellen niet).
async function syncLocked(list) {
  const now = Date.now();
  const snap = await lockRef.get();
  const have = (snap.exists ? snap.data().ids || [] : []).slice().sort();
  // Wat eenmaal dicht is, blijft dicht (ook als iemand op Wikipedia een tijd verschuift)
  const ids = new Set(list.map((m) => m.id));
  const exp = api.expStarts ? api.expStarts(list, now) : null;
  const want = [...new Set([...have.filter((id) => ids.has(id)), ...list.filter((m) => isLocked(m, now, exp)).map((m) => m.id)])].sort();
  if (JSON.stringify(have) !== JSON.stringify(want)) {
    await lockRef.set({ ids: want });
    await pubRef.set({ locked: want }, { merge: true });
    log('vastgezet:', want.length, '(was', have.length + ')');
  }
  return new Set(want);
}

// ---- Stap 3: deelnemers bundelen ----
async function thumb(photo) {
  if (typeof photo !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(photo)) return null;
  try {
    const buf = Buffer.from(photo.split(',')[1], 'base64');
    const out = await sharp(buf).resize(64, 64, { fit: 'cover' }).jpeg({ quality: 70 }).toBuffer();
    return 'data:image/jpeg;base64,' + out.toString('base64');
  } catch { return null; }
}
// Compacte bundel: per wedstrijd één tekst met 2 tekens per deelnemer ("31" = 3-1, "--" = niets)
function buildShard(uids, users, preds, lockedIds, bonusOpen) {
  const sh = { u: uids, n: uids.map((uid) => String((users[uid] || {}).name || 'Speler').slice(0, 30)), m: {}, g: {}, b: {} };
  for (const id of lockedIds) {
    let str = '', any = false;
    for (const uid of uids) {
      const v = ((preds[uid] || {}).matches || {})[id];
      const ok = v && Number.isInteger(Number(v.s1)) && Number.isInteger(Number(v.s2)) && v.s1 >= 0 && v.s2 >= 0 && v.s1 <= 9 && v.s2 <= 9;
      str += ok ? `${Number(v.s1)}${Number(v.s2)}` : '--';
      if (ok) any = true;
    }
    if (any) sh.m[id] = str;
  }
  const lockedSet = new Set(lockedIds);
  for (const uid of uids) {
    const p = preds[uid] || {};
    const g = {};
    for (const [rk, id] of Object.entries(p.golden || {})) if (id && lockedSet.has(id)) g[rk] = id;
    if (Object.keys(g).length) sh.g[uid] = g;
    if (!bonusOpen && p.bonus && typeof p.bonus === 'object') {
      // Alleen de vier bonusvragen, kort (een te groot document zou alle bundels blokkeren)
      const b = {};
      for (const k of ['champion', 'runnerUp', 'most180', 'total180', 'highestAvg', 'bestDutch', 'highestCheckout', 'nineDarters']) {
        const v = p.bonus[k];
        if (typeof v === 'string' && v) b[k] = v.slice(0, 60);
        else if (typeof v === 'number' && Number.isFinite(v)) b[k] = v;
        else if (typeof v === 'boolean') b[k] = v;
      }
      if (Object.keys(b).length) sh.b[uid] = b;
    }
  }
  return sh;
}
async function syncShards(list, locked) {
  const now = Date.now();
  const bonusOpen = now < BONUS_DEADLINE;
  const st = (await stateRef.get()).data() || {};
  const lockSig = String(locked.size) + ':' + (bonusOpen ? 0 : 1) + ':' + SHARDS;
  const full = !st.lastFull || st.lockSig !== lockSig || now - st.lastFull > FULL_EVERY_MS;
  const since = st.lastScan ? st.lastScan : Timestamp.fromMillis(0);
  const scanStart = Timestamp.now();
  const lockedIds = [...locked].sort();

  let users, preds, uidsAll;
  if (full) {
    const [us, ps] = await Promise.all([db.collection('users').get(), db.collection('predictions').get()]);
    users = Object.fromEntries(us.docs.map((d) => [d.id, d.data()]));
    preds = Object.fromEntries(ps.docs.map((d) => [d.id, d.data()]));
    uidsAll = Object.keys(users);
  } else {
    const us = await db.collection('users').where('updatedAt', '>', since).get();
    if (us.empty) { await stateRef.set({ lastScan: scanStart }, { merge: true }); return; }
    // Alleen de bundels van gewijzigde spelers opnieuw opbouwen
    const ks = new Set(us.docs.map((d) => shardOf(d.id)));
    users = {}; preds = {}; uidsAll = [];
    for (const k of ks) {
      const old = (await db.doc('public/' + k).get()).data() || { u: [] };
      for (const uid of old.u || []) uidsAll.push(uid);
    }
    for (const d of us.docs) if (!uidsAll.includes(d.id)) uidsAll.push(d.id);
    const refsU = uidsAll.map((u) => db.doc('users/' + u)), refsP = uidsAll.map((u) => db.doc('predictions/' + u));
    const [gu, gp] = await Promise.all([refsU.length ? db.getAll(...refsU) : [], refsP.length ? db.getAll(...refsP) : []]);
    gu.forEach((d) => { if (d.exists) users[d.id] = d.data(); });
    gp.forEach((d) => { if (d.exists) preds[d.id] = d.data(); });
    uidsAll = uidsAll.filter((u) => users[u]);
  }
  const groups = {};
  for (const uid of uidsAll) (groups[shardOf(uid)] ||= []).push(uid);
  if (full) for (let i = 0; i < SHARDS; i++) groups['s' + i] ||= [];
  const pub = (await pubRef.get()).data() || {};
  const ver = { ...(pub.shardVer || {}) };
  // Bundels buiten de huidige indeling (bijv. na 32 → 8) niet meer laten lezen
  if (full) for (const k of Object.keys(ver)) { const mm = /^[sf](\d+)$/.exec(k); if (mm && Number(mm[1]) >= SHARDS) delete ver[k]; }
  const b = db.batch();
  let n = 0;
  for (const [k, uids] of Object.entries(groups)) {
    uids.sort();
    const sh = buildShard(uids, users, preds, lockedIds, bonusOpen);
    const h = hash(sh);
    if (ver[k] !== h) { b.set(db.doc('public/' + k), sh); ver[k] = h; n++; }
    // Foto's apart: veranderen zelden, dus de app hoeft ze bijna nooit opnieuw te laden
    const fk = 'f' + k.slice(1);
    const ph = {};
    for (const uid of uids) { const t = await thumb((users[uid] || {}).photo); if (t) ph[uid] = t; }
    const fh = hash(ph);
    if (ver[fk] !== fh) { b.set(db.doc('public/' + fk), { p: ph }); ver[fk] = fh; n++; }
  }
  const pruned = Object.keys(pub.shardVer || {}).some((k) => !(k in ver));
  if (pruned) b.update(pubRef, { shardVer: ver });
  else if (n) b.set(pubRef, { shardVer: ver }, { merge: true });
  // Eenmalig: oude bundels van de 32-indeling verwijderen (oude foto's niet meer leesbaar)
  if (full && st.cleanedShards !== SHARDS) {
    for (let i = SHARDS; i < 32; i++) { b.delete(db.doc('public/s' + i)); b.delete(db.doc('public/f' + i)); }
  }
  b.set(stateRef, { lastScan: scanStart, ...(full ? { lastFull: now, lockSig, cleanedShards: SHARDS } : {}) }, { merge: true });
  await b.commit();
  log(full ? 'volledig opgebouwd:' : 'profielen bijgewerkt:', uidsAll.length, 'deelnemers,', n, 'bundels vernieuwd');
}

// ---- Hoofdlus ----
let lastErr = null;
for (let i = 0; i < ROUNDS_PER_RUN; i++) {
  const t0 = Date.now();
  try {
    let list;
    try { list = await syncMatches(); lastErr = null; }
    catch (e) {
      // Wikipedia (of de transactie) faalt: met de opgeslagen lijst toch op tijd op slot zetten.
      // Op slot zetten heeft alleen de klok nodig, geen Wikipedia.
      console.error('wedstrijden niet bijgewerkt:', e.message || e);
      const cur = (await pubRef.get()).data() || {};
      if (!Array.isArray(cur.list) || !cur.list.length) throw e;
      list = cur.list;
      const msg = String(e.message || e).slice(0, 200);
      const upd = {};
      if (msg !== lastErr) { lastErr = msg; upd.err = msg; upd.errAt = Date.now(); }
      // Teken van leven, zodat de apps niet na 3 uur naar de dure noodmodus gaan
      if (Date.now() - Number(cur.syncAt || 0) > HEARTBEAT_MS) upd.syncAt = Date.now();
      if (Object.keys(upd).length) await pubRef.set(upd, { merge: true });
    }
    const locked = await syncLocked(list);
    await syncShards(list, locked);
  } catch (e) {
    console.error('fout:', e.message || e);
    // Alleen schrijven als de fout anders is (elke schrijfactie kost alle open apps een leesbeurt)
    const msg = String(e.message || e).slice(0, 200);
    if (msg !== lastErr) { lastErr = msg; try { await pubRef.set({ err: msg, errAt: Date.now() }, { merge: true }); } catch {} }
  }
  if (i < ROUNDS_PER_RUN - 1) await sleep(Math.max(0, 60000 - (Date.now() - t0)));
}
log('klaar');
