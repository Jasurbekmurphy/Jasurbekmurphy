/* global state, Match, esc, toast, readWorkbook, readFile, findHeader, dbFieldIdx, companyKey, dialog, dbChanged */
'use strict';
// 📋 Ro'yxat (masalan, Stipendiya fayli) bo'yicha o'quvchilarni korxonalarga joylashtirish.
// Fayldagi har bir o'quvchi bazadan JShShIR (bo'lmasa F.I.Sh) bo'yicha topiladi va:
//   • korxonasi fayldagidek qilinadi;
//   • bazada guruhi yozilmagan bo'lsa — fayldagi guruh yoziladi (masalan 11-sinf bazasidagilar: Umumiy, Suv, Kompyuter);
//   • fayldagi guruhlarda bo'lib, faylda yo'q o'quvchilar alohida ko'rsatiladi (ularning eski korxonasini bo'shatish mumkin).
// Hech narsa ko'rib chiqish oynasida tasdiqlamaguningizcha bazaga yozilmaydi.

const pfClean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const pfGroup = (v) => Match.norm(pfClean(v)).replace(/\s+/g, '');

async function placeFromList(file) {
  if (!state.db) { toast('Baza bo\'sh', 'err'); return; }
  let wb;
  try { wb = readWorkbook(await readFile(file)); } catch (e) { toast("Faylni o'qib bo'lmadi: " + e.message, 'err'); return; }
  const raws = state.db.rows;
  const ji = state.db.fields.findIndex((f) => Match.canon(f.name).includes('jshshir'));
  const ni = state.db.nameIdx >= 0 ? state.db.nameIdx : 0;
  const gi = dbFieldIdx('gurux', 'guruh');
  const cfi = dbFieldIdx('korxonanomi', 'korxona');
  if (cfi < 0) { toast('Bazada korxona ustuni topilmadi', 'err'); return; }

  const byJ = new Map();
  if (ji >= 0) raws.forEach((r, i) => { const d = Match.digits(r[ji]); if (d.length === 14) { if (!byJ.has(d)) byJ.set(d, []); byJ.get(d).push(i); } });
  const toks = raws.map((r) => Match.personTokens(r[ni]));
  const used = new Set();
  const findRow = (j, name, grp) => {
    const d = Match.digits(j);
    const g = pfGroup(grp);
    if (d.length === 14 && byJ.has(d)) {
      let c = byJ.get(d).filter((i) => !used.has(i));
      if (c.length > 1 && g && gi >= 0) { const f = c.filter((i) => pfGroup(raws[i][gi]) === g); if (f.length) c = f; }
      if (c.length) return { i: c[0], how: 'j' };
    }
    const t = Match.personTokens(name);
    if (t.length < 2) return null;
    // avval shu guruh ichida, keyin butun bazada
    const pick = (cands, min, gap) => {
      let best = -1, bs = 0, second = 0;
      for (const i of cands) { const sc = Match.personScore(t, toks[i]); if (sc > bs) { second = bs; bs = sc; best = i; } else if (sc > second) second = sc; }
      return best >= 0 && bs >= min && bs - second >= gap ? best : -1;
    };
    const free = raws.map((_, i) => i).filter((i) => !used.has(i));
    if (g && gi >= 0) {
      const same = free.filter((i) => pfGroup(raws[i][gi]) === g);
      const b = pick(same, 0.82, 0.03);
      if (b >= 0) return { i: b, how: 'n' };
    }
    const b = pick(free, 0.88, 0.04);
    return b >= 0 ? { i: b, how: 'n' } : null;
  };

  const comp = [], grpFill = [], grpDiff = [], missing = [], same = [];
  const fileGroups = new Set();
  let seen = false;
  for (const name of wb.names) {
    const sh = wb.sheets[name];
    const h = findHeader(sh, {
      name: (c) => c.includes('fish') || c.includes('familiya'),
      j: (c) => c.includes('jshshir'),
      comp: (c) => c.includes('korxona') && !c.includes('haqiqiy') && !c.includes('masul'),
      g: (c) => c === 'guruh' || c === 'gurux' || c.startsWith('guruh') || c.startsWith('gurux'),
    });
    if (!h || h.cols.comp < 0) continue;
    seen = true;
    for (let r = h.row + 1; r < sh.rows; r++) {
      const row = sh.grid[r];
      const nm = h.cols.name >= 0 ? pfClean(row[h.cols.name]) : '';
      const j = h.cols.j >= 0 ? row[h.cols.j] : '';
      if (!nm && Match.digits(j).length < 10) continue;
      const cv = pfClean(row[h.cols.comp]);
      const gv = h.cols.g >= 0 ? pfClean(row[h.cols.g]) : '';
      if (gv) fileGroups.add(pfGroup(gv));
      const m = findRow(j, nm, gv);
      if (!m) { missing.push({ name: nm || String(j), group: gv, comp: cv }); continue; }
      used.add(m.i);
      const db = raws[m.i];
      if (cv && companyKey(cv) !== companyKey(db[cfi])) comp.push({ i: m.i, name: db[ni], from: pfClean(db[cfi]), to: cv, how: m.how });
      else same.push(m.i);
      if (gv && gi >= 0) {
        const cur = pfClean(db[gi]);
        if (!cur) grpFill.push({ i: m.i, name: db[ni], to: gv });
        else if (pfGroup(cur) !== pfGroup(gv)) grpDiff.push({ i: m.i, name: db[ni], from: cur, to: gv });
      }
    }
  }
  if (!seen) { toast('Faylda F.I.Sh va korxona ustunlari topilmadi', 'err'); return; }

  // Fayldagi guruhlarda turgan, lekin faylda yo'q o'quvchilar (masalan 67-guruhda eski "Oltin mato" qolganlar)
  const extra = gi >= 0 ? raws.map((r, i) => ({ r, i })).filter(({ r, i }) => !used.has(i) && fileGroups.has(pfGroup(r[gi])) && pfClean(r[cfi]))
    .map(({ r, i }) => ({ i, name: r[ni], group: pfClean(r[gi]), from: pfClean(r[cfi]) })) : [];
  extra.sort((a, b) => a.group.localeCompare(b.group, 'uz', { numeric: true }) || String(a.name).localeCompare(String(b.name), 'uz'));

  const li = (x, body) => `<li><b>${esc(x.name ?? '')}</b>${x.group ? ` <span class="muted small">${esc(x.group)}-guruh</span>` : ''}<div class="small">${body}</div></li>`;
  const list = (arr, f, open) => arr.length ? `<details ${open ? 'open' : ''}><summary>Ro'yxat (${arr.length})</summary><ul class="difflist">${arr.slice(0, 400).map(f).join('')}</ul></details>` : '';
  const dlg = dialog(`
    <form method="dialog" class="dlg-form">
      <div class="dlg-head"><h3>📋 Ro'yxat bo'yicha korxonalarni joylashtirish</h3><button type="button" class="icon-btn" data-close aria-label="Yopish">✕</button></div>
      <div class="dlg-body" style="grid-template-columns:1fr">
        <p class="small muted">Faylda ${used.size + missing.length} ta o'quvchi: bazadan topildi — <b>${used.size}</b>${missing.length ? `, topilmadi — <b class="warn">${missing.length}</b>` : ''}. ${same.length} tasining korxonasi allaqachon to'g'ri.</p>
        <label class="check"><input type="checkbox" id="pf-comp" ${comp.length ? 'checked' : 'disabled'}> 🏢 <b>${comp.length}</b> ta o'quvchining korxonasi fayldagidek o'zgaradi</label>
        ${list(comp, (x) => li(x, `<s>${esc(x.from || '—')}</s> → ${esc(x.to)}${x.how === 'n' ? ' <span class="badge">F.I.Sh bo\'yicha topildi</span>' : ''}`), comp.length <= 15)}
        <label class="check"><input type="checkbox" id="pf-gfill" ${grpFill.length ? 'checked' : 'disabled'}> 👥 <b>${grpFill.length}</b> ta o'quvchining guruhi yozilmagan — fayldagi guruh yoziladi</label>
        ${list(grpFill, (x) => li(x, `guruh: <b>${esc(x.to)}</b>`), grpFill.length <= 15)}
        ${grpDiff.length ? `<label class="check"><input type="checkbox" id="pf-gdiff"> ⚠️ <b>${grpDiff.length}</b> ta o'quvchining guruhi bazada boshqacha — fayldagiga almashtirilsin</label>
        ${list(grpDiff, (x) => li(x, `<s>${esc(x.from)}</s> → ${esc(x.to)}`), false)}` : ''}
        <label class="check"><input type="checkbox" id="pf-extra" ${extra.length ? 'checked' : 'disabled'}> 🧹 <b>${extra.length}</b> ta o'quvchi shu guruhlarda bor, lekin faylda yo'q — eski korxonasi olib tashlansin (biriktirilmagan bo'ladi)</label>
        ${list(extra, (x) => li(x, `<s>${esc(x.from)}</s> → —`), extra.length <= 15)}
        ${missing.length ? `<p class="warn small">Fayldagi ${missing.length} ta o'quvchi bazadan topilmadi (JShShIR ham, F.I.Sh ham mos kelmadi) — ular o'zgarmaydi:</p>
        ${list(missing, (x) => li(x, esc(x.comp || '')), missing.length <= 10)}` : ''}
        <p class="small muted">Faqat belgilangan o'zgarishlar bazaga yoziladi. Boshqa ustunlarga tegilmaydi.</p>
      </div>
      <div class="dlg-foot"><button type="button" data-close>Bekor qilish</button><button type="button" class="primary" id="pf-go">Bazaga yozish</button></div>
    </form>`);
  dlg.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => dlg.close()));
  dlg.querySelector('#pf-go').onclick = async () => {
    const on = (id) => { const el = dlg.querySelector(id); return !!(el && el.checked); };
    let n = 0;
    if (on('#pf-comp')) for (const x of comp) { raws[x.i][cfi] = x.to; n++; }
    if (on('#pf-gfill')) for (const x of grpFill) { raws[x.i][gi] = x.to; n++; }
    if (on('#pf-gdiff')) for (const x of grpDiff) { raws[x.i][gi] = x.to; n++; }
    if (on('#pf-extra')) for (const x of extra) { raws[x.i][cfi] = ''; n++; }
    dlg.close();
    if (!n) { toast("Hech narsa o'zgartirilmadi", 'ok'); return; }
    await dbChanged(`Bazaga yozildi ✓ — ${n} ta o'zgarish`);
  };
}
