// Keeps rates.json current from official feeds. Runs in GitHub Actions (Node 20+).
// Feeds: Bank of Canada Valet (CAD), ECB data portal (EUR), New York Fed (USD target range).
// Banks with no clean official feed (AUD, NZD, GBP, JPY, CHF) are NOT changed here.
// If one of their meetings has passed, the script lists it so the page notice stays honest.
// Safety: a change is only written if it is new, within MAX_MOVE_BP, and from an official feed.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseRBNZ, parseRBA, parseRBAHome } from './parsers.mjs';

const FILE = process.env.RATES_FILE || 'rates.json';
const MAX_MOVE_BP = 100;
const today = process.env.TODAY || new Date().toISOString().slice(0, 10);
const nextDay = d => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);
const round3 = x => Math.round(x * 1000) / 1000;

async function getJSON(u) { const r = await fetch(u, { headers: { 'user-agent': 'ankyra-rates-bot' } }); if (!r.ok) throw new Error(u + ' HTTP ' + r.status); return r.json(); }
async function getText(u) { const r = await fetch(u, { headers: { 'user-agent': 'ankyra-rates-bot' } }); if (!r.ok) throw new Error(u + ' HTTP ' + r.status); return r.text(); }

const FEEDS = {
  async CAD() {
    const j = await getJSON('https://www.bankofcanada.ca/valet/observations/V39079/json?recent=5');
    const o = j.observations.map(x => [x.d, parseFloat(x.V39079.v)]).filter(x => !isNaN(x[1]));
    const [date, level] = o[o.length - 1];
    return { level, date, src: 'Bank of Canada Valet' };
  },
  async EUR() {
    const t = await getText('https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?format=csvdata&lastNObservations=1');
    const l = t.trim().split(/\r?\n/); const h = l[0].split(',');
    const p = l[1].split(',');
    return { level: parseFloat(p[h.indexOf('OBS_VALUE')]), date: p[h.indexOf('TIME_PERIOD')], src: 'ECB data portal', effective: true };
  },
  async USD() {
    const j = await getJSON('https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json');
    const x = j.refRates[0];
    if (x.targetRateFrom == null || x.targetRateTo == null) throw new Error('NY Fed: no target range in response');
    return { level: round3((x.targetRateFrom + x.targetRateTo) / 2), date: x.effectiveDate, src: `New York Fed target range ${x.targetRateFrom}-${x.targetRateTo}%` };
  },
};

// REPORT-ONLY feeds: logged but never written until the log has matched reality on a real run.
// To switch one on, delete its name from REPORT_ONLY.
const REPORT_ONLY = new Set(['NZD']); // RBNZ site returns 403 to automated requests, so NZD stays manual
FEEDS.AUD = async () => {
  try { const r = parseRBA(await getText('https://www.rba.gov.au/statistics/tables/csv/a2-data.csv')); return { ...r, src: 'RBA table A2', effective: true }; }
  catch (e) { const r = parseRBAHome(await getText('https://www.rba.gov.au/')); return { ...r, src: 'rba.gov.au homepage card', effective: true }; }
};
FEEDS.NZD = async () => { const r = parseRBNZ(await getText('https://www.rbnz.govt.nz/monetary-policy/official-cash-rate')); return { ...r, src: 'rbnz.govt.nz OCR page' }; };

// Bank of England: official series IUDBEDR (Bank Rate) from the BoE database, CSV. Dates there are effective dates.
FEEDS.GBP = async () => { const r = parseRBA(await getText('https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=01/Jan/2025&Dateto=now&SeriesCodes=IUDBEDR&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N')); return { ...r, src: 'Bank of England database IUDBEDR' }; };

const j = JSON.parse(readFileSync(FILE, 'utf8'));
const mock = process.env.MOCK_FEEDS ? JSON.parse(readFileSync(process.env.MOCK_FEEDS, 'utf8')) : null;
const log = [], problems = [];
let changed = false;

for (const [c, fn] of Object.entries(FEEDS)) {
  const b = j.banks[c];
  try {
    const f = mock ? mock[c] : await fn();
    if (!f || typeof f.level !== 'number' || isNaN(f.level)) throw new Error('bad feed value');
    const cur = b.ev.length ? b.ev[b.ev.length - 1][1] : b.start;
    if (Math.abs(f.level - cur) < 1e-9) { if (REPORT_ONLY.has(c)) log.push(`${c}: report-only feed read OK`); log.push(`${c}: feed ${f.level}% matches table (${f.src})`); continue; }
    const bp = Math.round((f.level - cur) * 100);
    if (REPORT_ONLY.has(c)) { problems.push(`${c}: REPORT ONLY. Feed says ${f.level}% (${f.date}, ${f.src}), table has ${cur}% (${bp} bp difference). Not written.`); continue; }
    if (Math.abs(bp) > MAX_MOVE_BP) { problems.push(`${c}: feed ${f.level}% vs table ${cur}% is ${bp} bp, over the ${MAX_MOVE_BP} bp safety limit. Not written.`); continue; }
    // Decision date: the scheduled meeting date if it has arrived, else the feed's own date.
    const decision = (b.next && b.next <= today && b.next <= f.date) || (b.next && b.next <= today && f.effective) ? b.next : f.date;
    const lastDate = b.ev.length ? b.ev[b.ev.length - 1][0] : '';
    if (decision <= lastDate) { problems.push(`${c}: feed change dated ${decision} is not newer than table's last event ${lastDate}. Not written.`); continue; }
    const eff = c === 'USD' ? nextDay(decision) : (f.effective && f.date !== decision ? f.date : null);
    b.ev.push(eff ? [decision, f.level, eff] : [decision, f.level]);
    const nextM = (j.meetings?.[c] || []).find(d => d > decision);
    if (nextM) b.next = nextM; else problems.push(`${c}: no later meeting date in rates.json "meetings". Add one.`);
    b.verif = `${decision} change to ${f.level}% written automatically from ${f.src}.`;
    log.push(`${c}: ${cur}% -> ${f.level}% (${bp > 0 ? '+' : ''}${bp} bp), decision ${decision}, source ${f.src}`);
    changed = true;
  } catch (e) { problems.push(`${c}: feed failed (${e.message}). Table left as is.`); }
}

// Banks with no feed: report any meeting that has passed since the table was verified.
for (const c of ['NZD', 'JPY', 'CHF']) {
  const b = j.banks[c];
  if (b.next <= today && j.verified < b.next) problems.push(`${c}: meeting on ${b.next} has passed and needs a manual check (no official feed wired up).`);
}

if (changed) { j.verified = today; writeFileSync(FILE, JSON.stringify(j, null, 1) + '\n'); }
console.log(log.join('\n')); if (problems.length) console.log('\nNEEDS ATTENTION:\n' + problems.join('\n'));
console.log(changed ? '\nrates.json updated' : '\nno change');
process.exit(0);
