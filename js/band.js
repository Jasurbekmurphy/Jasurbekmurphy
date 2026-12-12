/* global companyKey, state, $, esc, toast, Match, saveLocal, cloudPush, studentKey, dbFieldIdx, XlsxWrite, downloadBlob, readWorkbook, readFile, dialog, findHeader, dispComp, computeView */
'use strict';
// Bandlik: o'quvchi qayerda ishlaydi va qanday asosda. Ma'lumot bazaning o'z ustunlarida saqlanadi:
//   Bandlik holati · Bandlik turi · Band bo'lgan korxona nomi · Band bo'lgan korxona INN · Ish haqqi
// (avval alohida state.band'da saqlanardi — birinchi ochilishda shu ustunlarga ko'chiriladi)

const bandUi = { q: '', group: '', kurs: '', comp: '', show: 'all', limit: 100, bw: null, bt: '', bs: '', bh: '', bonly: true };
const BAND_COLS = [
  ['h', 'Bandlik holati', (c) => c.includes('bandlikholat')],
  ['t', 'Bandlik turi', (c) => c.includes('bandlikturi')],
  ['w', "Band bo'lgan korxona nomi", (c) => c.startsWith('band') && c.includes('korxonanomi')],
  ['inn', "Band bo'lgan korxona INN", (c) => c.startsWith('band') && (c.includes('inn') || c.includes('stir'))],
  ['s', 'Ish haqqi', (c) => c.includes('ishxaqqi') || c.includes('ishhaqqi') || c.includes('ishhakki')],
];
const isBandField = (f) => BAND_COLS.some(([, , t]) => t(Match.canon(f.name)));
// Bandlik turi: kod ↔ yozuv
const PAY = [['naqd', '💵 Naqd pul asosida'], ['oylik', '📄 Buyruq asosida']];
const PAY_TEXT = { naqd: 'Naqd pul asosida', oylik: 'Buyruq asosida' };
const payCode = (v) => { const s = Match.norm(v || ''); return /naqd|nakd/.test(s) ? 'naqd' : /buyruk|buyruq|oylik|karta|plastik|bank/.test(s) ? 'oylik' : ''; };
const payLabel = (t) => PAY_TEXT[t] || '';
const HOLAT = ['Doimiy ishda', 'Mavsumiy ishda', "Nogironligi sababli ishlamaydi", "Harbiy xizmatda", 'Chet elda', 'Ishlamaydi'];
const fmtSum = (n) => (n ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : '');
const str = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());

let colCache = { f: null, n: 0, c: null };
// Bandlik ustunlarining indekslari; create = true bo'lsa — yo'qlari bazaga qo'shiladi
function bandCols(create) {
  const F = state.db.fields;
  if (!create && colCache.f === F && colCache.n === F.length) return colCache.c;
  const c = {};
  let added = false;
  for (const [k, label, test] of BAND_COLS) {
    let i = F.findIndex((f) => test(Match.canon(f.name)));
    if (i < 0 && create) { F.push({ col: -1, name: label, label, num: k === 's' }); i = F.length - 1; added = true; }
    c[k] = i;
  }
  if (added) for (const r of state.db.rows) while (r.length < F.length) r.push(null);
  colCache = { f: F, n: F.length, c };
  return c;
}
const hasBandCols = () => Object.values(bandCols(false)).some((i) => i >= 0);

function bandOf(raw) {
  if (!state.db) return {};
  const c = bandCols(false);
  const get = (k) => (c[k] >= 0 ? raw[c[k]] : null);
  const tl = str(get('t'));
  return { h: str(get('h')), tl, t: payCode(tl), w: str(get('w')), inn: str(get('inn')), s: +Match.digits(get('s')) || 0 };
}

// patch: { h, t (kod), w, inn, s } — bo'sh qiymat katakni tozalaydi
function setBandRow(raw, patch) {
  const c = bandCols(true);
  for (const [k, v] of Object.entries(patch)) {
    if (c[k] == null || c[k] < 0) continue;
    let val = v;
    if (k === 't') val = payLabel(v) || str(v);
    if (k === 's') val = +v || null;
    if (k === 'inn') val = Match.digits(v) || null;
    if (typeof val === 'string') val = str(val) || null;
    raw[c[k]] = val;
  }
}

let bandTimer = null;
async function bandChanged() {
  state.db.editedAt = Date.now();
  state.stale = true; // dashboard va boshqa bo'limlar ochilganda yangilanadi
  await saveLocal();
  clearTimeout(bandTimer);
  bandTimer = setTimeout(() => { computeView(); cloudPush(); }, 1500);
}

// Eski alohida saqlangan bandlik (state.band) bazadagi bandlik ustunlariga ko'chiriladi —
// faqat ustunlar butunlay bo'sh bo'lsa (masalan, endigina qo'shilgan yoki baza almashtirilgan). state.band zaxira bo'lib qoladi.
function migrateBand() {
  const old = state.band || {};
  if (!state.db || !Object.keys(old).length || !hasBandCols()) return 0;
  if (state.db.rows.some((raw) => { const b = bandOf(raw); return b.h || b.tl || b.w || b.inn || b.s; })) return 0;
  let n = 0;
  for (const raw of state.db.rows) {
    const b = old[studentKey(raw)];
    if (!b) continue;
    const cur = bandOf(raw), patch = {};
    if (b.w && !cur.w) patch.w = b.w;
    if (b.t && !cur.tl) patch.t = b.t;
    if (b.s && !cur.s) patch.s = b.s;
    if (Object.keys(patch).length) { setBandRow(raw, patch); n++; }
  }
  return n;
}

// Bazada bandlik ustunlari bo'lmasa — qo'shiladi (va avvalgi ma'lumot ko'chiriladi)
// "O'qish turi" (Grant / Kontrakt) ustuni — bazada bo'lmasa, oxiriga qo'shiladi (Tahrirlash bo'limida to'ldiriladi)
const STUDY_LABEL = "O'qish turi";
function ensureStudyCol() {
  const F = state.db.fields;
  if (F.some((f) => Match.canon(f.name).includes('oqishturi'))) return false;
  F.push({ col: -1, name: STUDY_LABEL, label: STUDY_LABEL, num: false });
  for (const r of state.db.rows) while (r.length < F.length) r.push(null);
  return true;
}

// "Baza toifasi": 9 baza (50–71 guruhlar) / 11 baza (11/1 – 11/8) — guruhdan aniqlanadi, bo'sh kataklarga o'zi yoziladi
const BASE_LABEL = 'Baza toifasi';
const baseOfGroup = (g) => { const s = String(g ?? '').trim(); return /^11\s*\//.test(s) ? '11 baza' : /^\d+$/.test(s) ? '9 baza' : ''; };
function ensureBaseCol() {
  const F = state.db.fields;
  let i = F.findIndex((f) => Match.canon(f.name).includes('bazatoifa'));
  let added = false;
  if (i < 0) { F.push({ col: -1, name: BASE_LABEL, label: BASE_LABEL, num: false }); i = F.length - 1; added = true; }
  const gi = dbFieldIdx('gurux', 'guruh');
  let n = 0;
  for (const r of state.db.rows) {
    while (r.length < F.length) r.push(null);
    if ((r[i] == null || String(r[i]).trim() === '') && gi >= 0) { const v = baseOfGroup(r[gi]); if (v) { r[i] = v; n++; } }
  }
  return added || n > 0;
}

function ensureBandCols() {
  if (state.db && ensureBaseCol()) bandChanged();
  if (state.db && ensureStudyCol()) { bandChanged(); toast("Bazaga «O'qish turi» ustuni qo'shildi (Grant / Kontrakt) — Tahrirlash bo'limida to'ldiring", 'ok'); }
  if (!state.db || hasBandCols() && Object.values(bandCols(false)).every((i) => i >= 0)) {
    const n = state.db ? migrateBand() : 0;
    if (n) { bandChanged(); toast(`Bandlik: ${n} ta o'quvchining avvalgi ma'lumoti bandlik ustunlariga ko'chirildi ✓`, 'ok'); }
    return;
  }
  bandCols(true);
  const n = migrateBand();
  bandChanged();
  toast(`Bazaga bandlik ustunlari qo'shildi${n ? ` · ${n} ta o'quvchining avvalgi ma'lumoti ko'chirildi` : ''} ✓`, 'ok');
}

function bandRows() {
  const db = state.view;
  const gi = dbFieldIdx('gurux', 'guruh'), ci = dbFieldIdx('bosqich', 'kurs');
  const cfi = dbFieldIdx('korxonanomi', 'korxona');
  const ni = db.nameIdx >= 0 ? db.nameIdx : 0;
  const q = Match.norm(bandUi.q);
  const all = db.rows.map((r, i) => ({ r, raw: state.db.rows[i], i }));
  const rows = all.filter(({ r, raw }) => {
    if (bandUi.group && String(r[gi] ?? '').trim() !== bandUi.group) return false;
    if (bandUi.kurs && String(r[ci] ?? '').trim() !== bandUi.kurs) return false;
    // bazadagi biriktirilgan (dual ta'lim) korxona bo'yicha
    if (bandUi.comp && (cfi < 0 || (companyKey(raw[cfi]) || '__none') !== bandUi.comp)) return false;
    const b = bandOf(raw);
    if (bandUi.show === 'work' && !b.w) return false;
    if (bandUi.show === 'nowork' && b.w) return false;
    if (bandUi.show === 'oylik' && b.t !== 'oylik') return false;
    if (bandUi.show === 'naqd' && b.t !== 'naqd') return false;
    if (bandUi.show.startsWith('h:') && b.h !== bandUi.show.slice(2)) return false;
    if (q && !Match.norm(r[ni]).includes(q) && !Match.norm(b.w).includes(q) && !String(b.inn).includes(bandUi.q.trim())) return false;
    return true;
  });
  return { all, rows, gi, ci, ni, cfi };
}

// Korxonalar ro'yxati (filtr uchun): kalit, nom, o'quvchilar soni — ko'pidan kamiga
function bandCompanies(all, cfi) {
  if (cfi < 0) return [];
  const m = new Map();
  for (const { raw } of all) {
    const k = companyKey(raw[cfi]) || '__none';
    if (!m.has(k)) m.set(k, { k, name: k === '__none' ? '(korxonasiz)' : dispComp(String(raw[cfi]).trim()), n: 0 });
    m.get(k).n++;
  }
  return [...m.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'uz'));
}

function bandStats(list) {
  let work = 0, oylik = 0, naqd = 0, sum = 0, sumN = 0;
  for (const { raw } of list) {
    const b = bandOf(raw);
    if (b.w) work++;
    if (b.t === 'oylik') oylik++;
    if (b.t === 'naqd') naqd++;
    if (b.s) { sum += b.s; sumN++; }
  }
  return { total: list.length, work, oylik, naqd, avg: sumN ? Math.round(sum / sumN) : 0 };
}

function bandStatsHtml(st) {
  return `
    <div><b>${st.total}</b><span>o'quvchi</span></div>
    <div class="ok"><b>${st.work}</b><span>band (korxona yozilgan)</span></div>
    <div><b>${st.oylik}</b><span>📄 buyruq asosida</span></div>
    <div class="warn"><b>${st.naqd}</b><span>💵 naqd pul asosida</span></div>
    <div><b>${st.avg ? fmtSum(st.avg) : '—'}</b><span>o'rtacha ish haqqi, so'm</span></div>`;
}

function holatOptions(all) {
  const set = new Set(HOLAT);
  for (const { raw } of all) { const h = bandOf(raw).h; if (h) set.add(h); }
  return [...set];
}

function renderBand() {
  const box = $('#band-body');
  if (!box) return;
  if (!state.db || !state.view) { box.innerHTML = '<div class="box"><p class="muted">Baza bo\'sh. Avval "Baza" bo\'limida asosiy jadvalni yuklang.</p></div>'; return; }
  ensureBandCols();
  const { all, rows, gi, ci, ni, cfi } = bandRows();
  const comps = bandCompanies(all, cfi);
  const selComp = comps.find((c) => c.k === bandUi.comp);
  if (bandUi.comp && !selComp) bandUi.comp = '';
  const vals = (idx) => (idx < 0 ? [] : [...new Set(all.map(({ r }) => String(r[idx] ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uz', { numeric: true })));
  const holats = holatOptions(all);
  const shown = rows.slice(0, bandUi.limit);
  box.innerHTML = `
    <div class="box">
      <div class="stats" id="band-stats">${bandStatsHtml(bandStats(rows))}</div>
      <div class="band-bar">
        <input type="search" id="bd-q" placeholder="F.I.Sh, korxona yoki INN…" value="${esc(bandUi.q)}">
        ${ci >= 0 ? `<select id="bd-kurs"><option value="">Barcha kurslar</option>${vals(ci).map((v) => `<option value="${esc(v)}" ${bandUi.kurs === v ? 'selected' : ''}>${esc(v)}-kurs</option>`).join('')}</select>` : ''}
        ${gi >= 0 ? `<select id="bd-group"><option value="">Barcha guruhlar</option>${vals(gi).map((v) => `<option ${bandUi.group === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>` : ''}
        ${comps.length ? `<select id="bd-comp" title="Dual ta'limga biriktirilgan korxona"><option value="">Barcha korxonalar (dual)</option>${comps.map((c) => `<option value="${esc(c.k)}" ${bandUi.comp === c.k ? 'selected' : ''}>${esc(c.name)} (${c.n})</option>`).join('')}</select>` : ''}
        <select id="bd-show">
          ${[['all', 'Hammasi'], ['work', 'Band (korxona yozilgan)'], ['nowork', 'Korxona yozilmagan'], ['oylik', '📄 Buyruq asosida'], ['naqd', '💵 Naqd pul asosida'], ...holats.map((h) => ['h:' + h, 'Holati: ' + h])].map(([k, l]) => `<option value="${esc(k)}" ${bandUi.show === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
      </div>
      <datalist id="bd-holat">${holats.map((h) => `<option value="${esc(h)}">`).join('')}</datalist>
      ${rows.length ? `<details class="band-bulk" ${bandUi.bulkOpen ? 'open' : ''}>
        <summary>✏️ Ro'yxatdagi <b>${rows.length}</b> ta o'quvchiga birdan yozish</summary>
        <div class="bb-row">
          <input id="bb-h" list="bd-holat" placeholder="Bandlik holati" value="${esc(bandUi.bh)}">
          <select id="bb-t"><option value="">Bandlik turi o'zgarmasin</option>${PAY.map(([t, l]) => `<option value="${t}" ${bandUi.bt === t ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <input id="bb-w" placeholder="Band bo'lgan korxona nomi" value="${esc(bandUi.bw != null ? bandUi.bw : selComp && selComp.k !== '__none' ? selComp.name : '')}">
          <input id="bb-s" placeholder="Ish haqqi, so'm" inputmode="numeric" value="${esc(bandUi.bs)}">
          <button class="primary" id="bb-go">Qo'llash</button>
        </div>
        <label class="check small"><input type="checkbox" id="bb-only" ${bandUi.bonly ? 'checked' : ''}> Faqat bo'sh kataklarga yozish (oldin yozilganlari o'zgarmasin)</label>
        <p class="small muted">Bo'sh qoldirilgan maydon o'zgartirilmaydi. Korxona tanlansa, korxona nomiga uning nomi o'zi qo'yiladi.</p>
      </details>` : ''}
      <div class="band-xl">
        <button id="bd-xl">⬇ Excel</button>
        <label class="file-btn">📤 Excel'dan yuklash<input type="file" id="bd-file" accept=".xlsx,.xlsm,.xls"></label>
        <span class="small muted">Excel'ni yuklab oling, to'ldiring va qaytarib yuklang — o'quvchilar JShShIR yoki F.I.Sh bo'yicha topiladi.</span>
      </div>
    </div>
    <div class="box band-list">
      <div class="band-row band-head"><span>№</span><span>F.I.Sh</span><span>Bandlik holati</span><span>Bandlik turi</span><span>Band bo'lgan korxona nomi</span><span>INN</span><span>Ish haqqi</span></div>
      ${shown.map(({ r, raw }, k) => {
        const b = bandOf(raw);
        return `<div class="band-row ${b.w ? 'on' : ''}" data-i="${state.db.rows.indexOf(raw)}">
          <span class="bd-n">${k + 1}</span>
          <span class="bd-name"><b>${esc(r[ni] ?? '')}</b><span class="muted small">${gi >= 0 ? esc(r[gi] ?? '') + '-guruh' : ''}${ci >= 0 && r[ci] != null ? ' · ' + esc(r[ci]) + '-kurs' : ''}</span></span>
          <input class="bd-h" list="bd-holat" value="${esc(b.h)}" placeholder="Holati…">
          <span class="seg bd-t">${PAY.map(([t, l]) => `<button type="button" data-t="${t}" class="${b.t === t ? 'on' : ''}" title="${esc(payLabel(t))}">${l}</button>`).join('')}</span>
          <input class="bd-w" value="${esc(dispComp(b.w))}" placeholder="Korxona nomi…">
          <input class="bd-inn" value="${esc(b.inn)}" inputmode="numeric" placeholder="INN">
          <input class="bd-s" value="${esc(fmtSum(b.s))}" inputmode="numeric" placeholder="0">
        </div>`;
      }).join('') || '<p class="muted">Hech kim topilmadi.</p>'}
      ${rows.length > shown.length ? `<button class="more-btn" id="bd-more">Yana ${Math.min(100, rows.length - shown.length)} ta ko'rsatish (jami ${rows.length})</button>` : ''}
    </div>`;
  bindBand(box, rows);
}

function bindBand(box, rows) {
  const keepFocus = (id, fn) => {
    const el = $(id);
    if (!el) return;
    el.oninput = (e) => { const pos = e.target.selectionStart; fn(e.target.value); bandUi.limit = 100; renderBand(); const n = $(id); n.focus(); n.setSelectionRange(pos, pos); };
  };
  keepFocus('#bd-q', (v) => { bandUi.q = v; });
  const sel = (id, k) => { const el = $(id); if (el) el.onchange = () => { bandUi[k] = el.value; bandUi.limit = 100; renderBand(); }; };
  sel('#bd-kurs', 'kurs'); sel('#bd-group', 'group'); sel('#bd-show', 'show');
  const cs = $('#bd-comp'); if (cs) cs.onchange = () => { bandUi.comp = cs.value; bandUi.bw = null; bandUi.limit = 100; renderBand(); };
  const bulk = box.querySelector('.band-bulk');
  if (bulk) {
    bulk.ontoggle = () => { bandUi.bulkOpen = bulk.open; };
    const bh = $('#bb-h'), bw = $('#bb-w'), bt = $('#bb-t'), bs = $('#bb-s'), bo = $('#bb-only');
    bh.oninput = () => { bandUi.bh = bh.value; };
    bw.oninput = () => { bandUi.bw = bw.value; };
    bt.onchange = () => { bandUi.bt = bt.value; };
    bs.oninput = () => { const d = Match.digits(bs.value).slice(0, 12); bs.value = fmtSum(d); bandUi.bs = bs.value; };
    bo.onchange = () => { bandUi.bonly = bo.checked; };
    $('#bb-go').onclick = async () => {
      const h = str(bh.value), w = str(bw.value), t = bt.value, sum = +Match.digits(bs.value) || 0;
      if (!h && !w && !t && !sum) { toast("Yoziladigan qiymat kiritilmagan", 'err'); return; }
      const what = [h && `holati: «${h}»`, t && `turi: ${payLabel(t)}`, w && `korxona: «${w}»`, sum && `ish haqqi: ${fmtSum(sum)} so'm`].filter(Boolean).join(', ');
      if (!confirm(`${rows.length} ta o'quvchiga ${what} yozilsinmi?${bo.checked ? "\n(Oldin yozilgan qiymatlar o'zgarmaydi.)" : "\n(Oldin yozilganlari ham almashtiriladi!)"}`)) return;
      let n = 0;
      for (const { raw } of rows) {
        const cur = bandOf(raw), patch = {};
        if (h && (!bo.checked || !cur.h)) patch.h = h;
        if (w && (!bo.checked || !cur.w)) patch.w = w;
        if (t && (!bo.checked || !cur.tl)) patch.t = t;
        if (sum && (!bo.checked || !cur.s)) patch.s = sum;
        if (Object.keys(patch).length) { setBandRow(raw, patch); n++; }
      }
      await bandChanged();
      renderBand();
      toast(`${n} ta o'quvchining bandligi yangilandi ✓`, 'ok');
    };
  }
  const more = $('#bd-more');
  if (more) more.onclick = () => { bandUi.limit += 100; renderBand(); };
  const refreshStats = () => { const el = $('#band-stats'); if (el) el.innerHTML = bandStatsHtml(bandStats(rows)); };
  box.querySelectorAll('.band-row[data-i]').forEach((row) => {
    const raw = state.db.rows[+row.dataset.i];
    if (!raw) return;
    const save = async (patch) => { setBandRow(raw, patch); row.classList.toggle('on', !!bandOf(raw).w); refreshStats(); await bandChanged(); };
    row.querySelector('.bd-h').onchange = (e) => save({ h: e.target.value });
    row.querySelector('.bd-w').onchange = (e) => save({ w: e.target.value });
    const inn = row.querySelector('.bd-inn');
    inn.oninput = () => { inn.value = Match.digits(inn.value).slice(0, 14); };
    inn.onchange = () => save({ inn: inn.value });
    const s = row.querySelector('.bd-s');
    s.oninput = () => { const d = Match.digits(s.value).slice(0, 12); const pos = s.value.length - s.selectionStart; s.value = fmtSum(d); const p = Math.max(0, s.value.length - pos); s.setSelectionRange(p, p); };
    s.onchange = () => save({ s: +Match.digits(s.value) || 0 });
    row.querySelectorAll('[data-t]').forEach((b) => (b.onclick = async () => {
      const t = bandOf(raw).t === b.dataset.t ? '' : b.dataset.t;
      row.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x.dataset.t === t));
      await save({ t });
    }));
  });
  $('#bd-xl').onclick = downloadBand;
  $('#bd-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBand(f); };
}

async function downloadBand() {
  const { rows, gi, ci, ni } = bandRows();
  const ji = state.db.fields.findIndex((f) => Match.canon(f.name).includes('jshshir'));
  const out = rows.map(({ r, raw }, k) => {
    const b = bandOf(raw);
    return [k + 1, r[ni] ?? '', ji >= 0 ? String(raw[ji] ?? '') : '', ci >= 0 ? r[ci] ?? '' : '', gi >= 0 ? r[gi] ?? '' : '', b.h, b.tl, b.w, b.inn, b.s || ''];
  });
  const blob = await XlsxWrite.buildWorkbook({
    title: "O'quvchilar bandligi", sheetName: 'Bandlik',
    headers: ['№', 'F.I.Sh', 'JShShIR', 'Kurs', 'Guruh', 'Bandlik holati', 'Bandlik turi', "Band bo'lgan korxona nomi", "Band bo'lgan korxona INN", 'Ish haqqi'],
    rows: out, minWidths: [5, 34, 16, 6, 8, 20, 18, 34, 14, 14],
  });
  downloadBlob(blob, 'Bandlik.xlsx');
}

async function importBand(file) {
  let wb;
  try { wb = readWorkbook(await readFile(file)); } catch (e) { toast("Faylni o'qib bo'lmadi: " + e.message, 'err'); return; }
  const raws = state.db.rows;
  const ji = state.db.fields.findIndex((f) => Match.canon(f.name).includes('jshshir'));
  const ni = state.db.nameIdx >= 0 ? state.db.nameIdx : 0;
  const byJ = new Map();
  if (ji >= 0) raws.forEach((r) => { const d = Match.digits(r[ji]); if (d.length === 14) byJ.set(d, r); });
  const toks = raws.map((r) => Match.personTokens(r[ni]));
  const findRow = (j, name) => {
    const d = Match.digits(j);
    if (d.length === 14 && byJ.has(d)) return byJ.get(d);
    const t = Match.personTokens(name);
    if (t.length < 2) return null;
    let best = -1, bs = 0, second = 0;
    toks.forEach((tk, i) => { const sc = Match.personScore(t, tk); if (sc > bs) { second = bs; bs = sc; best = i; } else if (sc > second) second = sc; });
    return best >= 0 && bs >= 0.88 && bs - second >= 0.04 ? raws[best] : null;
  };
  const updates = new Map(), missing = [];
  for (const name of wb.names) {
    const sh = wb.sheets[name];
    const h = findHeader(sh, {
      name: (c) => c.includes('fish') || c.includes('familiya'),
      j: (c) => c.includes('jshshir'),
      h: (c) => c.includes('bandlikholat'),
      t: (c) => c.includes('bandlikturi') || c.includes('tolovturi'),
      w: (c) => (c.includes('band') && c.includes('korxona') && !c.includes('inn')) || c.includes('ishjoyi'),
      inn: (c) => c.includes('inn') || c.includes('stir'),
      s: (c) => c.includes('ishxaqqi') || c.includes('ishhaqqi') || ((c.includes('oylik') || c.includes('maosh')) && !c.includes('tolovturi')),
    });
    if (!h || ['h', 't', 'w', 'inn', 's'].every((k) => h.cols[k] < 0)) continue;
    for (let r = h.row + 1; r < sh.rows; r++) {
      const g = sh.grid[r];
      const cell = (k) => (h.cols[k] >= 0 ? str(g[h.cols[k]]) : '');
      const nm = cell('name'), j = h.cols.j >= 0 ? g[h.cols.j] : '';
      const patch = {};
      if (cell('h')) patch.h = cell('h');
      if (cell('t')) patch.t = payCode(cell('t')) || cell('t');
      if (cell('w')) patch.w = cell('w');
      if (Match.digits(cell('inn'))) patch.inn = cell('inn');
      if (+Match.digits(cell('s'))) patch.s = +Match.digits(cell('s'));
      if (!Object.keys(patch).length) continue;
      const row = findRow(j, nm);
      if (!row) { if (nm || j) missing.push(nm || String(j)); continue; }
      updates.set(row, { ...(updates.get(row) || {}), ...patch });
    }
  }
  if (!updates.size && !missing.length) { toast("Faylda bandlik ustunlari topilmadi (Bandlik holati / turi / korxona nomi / INN / Ish haqqi)", 'err'); return; }
  const dlg = dialog(`
    <form method="dialog" class="dlg-form">
      <div class="dlg-head"><h3>📤 Bandlik ma'lumotlarini yuklash</h3><button type="button" class="icon-btn" data-close aria-label="Yopish">✕</button></div>
      <div class="dlg-body" style="grid-template-columns:1fr">
        <p><b>${updates.size}</b> ta o'quvchi topildi va yangilanadi. Faylda bo'sh kataklar bazadagini o'chirmaydi.</p>
        ${missing.length ? `<details><summary class="warn">Bazada topilmadi — olinmaydi (${missing.length})</summary><ul class="small">${missing.slice(0, 200).map((m) => `<li>${esc(m)}</li>`).join('')}</ul></details>` : ''}
      </div>
      <div class="dlg-foot"><button type="button" data-close>Bekor qilish</button><button type="button" class="primary" id="bi-go" ${updates.size ? '' : 'disabled'}>Yuklash</button></div>
    </form>`);
  dlg.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => dlg.close()));
  dlg.querySelector('#bi-go').onclick = async () => {
    for (const [row, patch] of updates) setBandRow(row, patch);
    dlg.close();
    await bandChanged();
    renderBand();
    toast(`${updates.size} ta o'quvchining bandligi yangilandi ✓`, 'ok');
  };
}
