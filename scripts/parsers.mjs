// Pure parsers for official pages and files, kept separate so they can be tested without network.
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// "09 Dec 2026", "9 December 2026", "04-Nov-2026", "2026-12-09", "09/12/2026" (day first) -> "2026-12-09"
export function toISO(s) {
  s = String(s).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-](\d{4})$/)) && MON[m[2].toLowerCase()] != null)
    return `${m[3]}-${String(MON[m[2].toLowerCase()] + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

// RBNZ "official cash rate" page text: "Official Cash Rate 3.0 % Updated: 2:00pm, 09 Dec 2026 Next update: 2:00pm, 10 Feb 2027"
export function parseRBNZ(text) {
  const t = text.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const lvl = t.match(/Official Cash Rate\s*([\d.]+)\s*%/i);
  const upd = t.match(/Updated:\s*[\d:apm]+,?\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
  const nxt = t.match(/Next update:\s*[\d:apm]+,?\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
  if (!lvl || !upd) throw new Error('RBNZ page layout not recognised');
  return { level: parseFloat(lvl[1]), date: toISO(upd[1]), next: nxt ? toISO(nxt[1]) : null };
}

// RBA statistical table A2 (CSV). Finds the "cash rate target" column from the header, falls back to the last number.
export function parseRBA(csv) {
  const lines = csv.split(/\r?\n/).map(l => l.split(',').map(c => c.replace(/^"|"$/g, '').trim()));
  let col = -1;
  for (const r of lines) { const i = r.findIndex(c => /cash rate target/i.test(c) && !/change/i.test(c)); if (i >= 0) { col = i; break; } }
  const rows = [];
  for (const r of lines) {
    const d = toISO(r[0]); if (!d) continue;
    const nums = r.map((c, i) => [i, parseFloat(c)]).filter(x => !isNaN(x[1]));
    if (!nums.length) continue;
    const v = col >= 0 && !isNaN(parseFloat(r[col])) ? parseFloat(r[col]) : nums[nums.length - 1][1];
    rows.push([d, v]);
  }
  if (!rows.length) throw new Error('RBA file layout not recognised');
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const [date, level] = rows[rows.length - 1];
  return { level, date };
}

// RBA homepage card text: "Cash rate target 4.85 % Effective date 9 December 2026 Next update 2.30 pm, 9 February 2027"
export function parseRBAHome(text) {
  const t = text.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const lvl = t.match(/Cash rate target\s*([\d.]+)\s*%/i);
  const eff = t.match(/Effective date\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
  const nxt = t.match(/Next update\s*[\d.:]+\s*[ap]m,?\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i);
  if (!lvl || !eff) throw new Error('RBA homepage layout not recognised');
  return { level: parseFloat(lvl[1]), date: toISO(eff[1]), next: nxt ? toISO(nxt[1]) : null };
}
