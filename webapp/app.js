/* ───────────────────────── утилиты ───────────────────────── */
const $  = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2,'0');
const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const WD_SHORT = ['вс','пн','вт','ср','чт','пт','сб'];

function startOfDay(d){ return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n){ const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function addMinutes(d, n){ return new Date(d.getTime() + n * MIN); }
function atTime(d, h, m = 0){ const x = new Date(d); x.setHours(h, m, 0, 0); return x; }
function plural(n, forms){
  const a = Math.abs(n) % 100, b = a % 10;
  if(a > 10 && a < 20) return forms[2];
  if(b > 1 && b < 5) return forms[1];
  if(b === 1) return forms[0];
  return forms[2];
}
function fmtDateShort(d, now = nowTz()){
  let s = WD_SHORT[d.getDay()] + ' ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1);
  if(Math.abs(d - now) > 60 * DAY) s += '.' + String(d.getFullYear()).slice(2);
  return s;
}
function fmtDateTime(d, now = nowTz()){
  return fmtDateShort(d, now) + ' · ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function fmtRel(d, now = nowTz()){
  const diff = d - now, abs = Math.abs(diff);
  const pre = diff > 0 ? 'через ' : '';
  const post = diff > 0 ? '' : ' назад';
  const mins = Math.round(abs / MIN);
  if(mins < 60) return pre + mins + ' мин' + post;
  const h = Math.round(abs / HOUR);
  if(h < 24) return pre + h + ' ' + plural(h, ['час','часа','часов']) + post;
  const days = Math.round(abs / DAY);
  return pre + days + ' ' + plural(days, ['день','дня','дней']) + post;
}
function eveningDate(now){
  const e = atTime(now, 19, 0);
  return now < e ? e : atTime(addDays(now, 1), 19, 0);
}
function nextMondayDate(now){
  const d = startOfDay(now);
  const diff = ((1 - d.getDay() + 7) % 7) || 7;
  return atTime(addDays(d, diff), 23, 59);
}

/* ───────────────────────── данные ───────────────────────── */
const tg = window.Telegram?.WebApp;
const inTg = !!tg?.initData;
const state = { tasks: [], settings: null, tz: undefined };

/* Интерфейс считает в «настенном» времени пояса из настроек бота: локальные поля Date = часы в state.tz */
function toWall(ms){
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: state.tz, hourCycle: 'h23',
    year:'numeric', month:'numeric', day:'numeric', hour:'numeric', minute:'numeric', second:'numeric' })
    .formatToParts(ms).map(x => [x.type, +x.value]));
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
function fromWall(d){
  const want = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
  let ms = want;
  for(let i = 0; i < 2; i++){
    const w = toWall(ms);
    ms += want - Date.UTC(w.getFullYear(), w.getMonth(), w.getDate(), w.getHours(), w.getMinutes());
  }
  return ms;
}
function nowTz(){ return toWall(Date.now()); }

const TOKEN_KEY = 'planner-token';
const store = {
  get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } },
  set(k, v){ try{ v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); }catch(e){} }
};
const authHeader = () => inTg ? 'tma ' + tg.initData : 'Bearer ' + (store.get(TOKEN_KEY) || '-');

async function api(path, method = 'GET', body){
  const res = await fetch('api/' + path, { method, body: body && JSON.stringify(body),
    headers: { authorization: authHeader(), ...(body && { 'content-type':'application/json' }) } });
  const data = await res.json();
  if(res.status === 401 && !inTg) showLogin();
  if(!res.ok) throw new Error(data.error || 'Ошибка сервера');
  return data;
}
const toTask = (t, status) => ({ ...t, status, p: t.priority,
  due: t.dueAt ? toWall(t.dueAt) : null, doneAt: t.doneAt ? toWall(t.doneAt) : null,
  reminders: t.reminders.map(r => ({ at: toWall(r.at), offset: r.offset, label: offsetLabel(r.offset) })) });
const offsetLabel = o => o === null ? '' : o === -1 ? 'Утром' : o % 1440 === 0 ? o / 1440 + ' дн' : o % 60 === 0 ? o / 60 + ' ч' : o + ' мин';

async function refresh(){
  const [list, archive, settings] = await Promise.all([api('tasks?view=all'), api('archive'), api('settings')]);
  state.settings = settings;
  state.tz = list.tz;
  state.tasks = [...list.tasks.map(t => toTask(t, 'active')), ...archive.tasks.map(t => toTask(t, 'done'))];
  if(currentView !== 'task'){
    const top = $('#content').scrollTop;
    go(currentView);
    $('#content').scrollTop = top;
  }
}
/* любое изменение: запрос, затем свежие данные с сервера */
async function act(fn, message){
  try{
    const res = await fn();
    tg?.HapticFeedback?.notificationOccurred('success');
    if(message) toast(message, res?.undoId && (() => act(() => api('undo', 'POST', { undoId: res.undoId }))));
    return true;
  }catch(e){ toast(e.message); return false; }
  finally{ await refresh().catch(e => toast(e.message)); }
}
const saveReminders = (t, rems) => api(`tasks/${t.id}/reminders`, 'PUT',
  { version: t.version, list: rems.map(r => ({ at: fromWall(r.at), offset: r.offset ?? null })) });

/* ───────────────────────── тема ───────────────────────── */
const THEME_KEY = 'planner-theme';
const mqDark = matchMedia('(prefers-color-scheme: dark)');

function themePref(){
  try{ return localStorage.getItem(THEME_KEY) || 'dark'; }catch(e){ return 'dark'; }
}
function resolveTheme(pref){
  return pref !== 'auto' ? pref : ((inTg ? tg.colorScheme === 'dark' : mqDark.matches) ? 'dark' : 'light');
}
function applyTheme(pref, persist = true){
  if(persist) try{ localStorage.setItem(THEME_KEY, pref); }catch(e){}
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
  const tp = tg?.themeParams || {};
  for(const [css, key] of [['--paper','bg_color'],['--paper-2','secondary_bg_color'],['--ink','text_color'],['--ink-2','hint_color'],['--marker','button_color'],['--on-marker','button_text_color']]){
    if(pref === 'auto' && tp[key]) document.documentElement.style.setProperty(css, tp[key]);
    else document.documentElement.style.removeProperty(css);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
  if(meta) meta.setAttribute('content', bg);
  // шапка и низ Telegram в цвет приложения
  for(const fn of ['setHeaderColor','setBackgroundColor','setBottomBarColor']) try{ tg?.[fn]?.(bg); }catch(e){}
  $$('#themeSeg button').forEach(b =>
    b.setAttribute('aria-checked', String(b.dataset.themeOpt === pref)));
}
tg?.onEvent?.('themeChanged', () => applyTheme(themePref(), false));
if(mqDark.addEventListener){
  mqDark.addEventListener('change', () => {
    if(themePref() === 'auto') applyTheme('auto', false);
  });
}

/* ───────────────────────── секции и мета ───────────────────────── */
const SECTIONS = [
  ['overdue','Просрочено'],
  ['today','Сегодня'],
  ['tomorrow','Завтра'],
  ['week','Эта неделя'],
  ['later','Позже'],
  ['none','Без срока']
];

function sectionOf(t, now = nowTz()){
  if(t.status === 'done') return 'done';
  if(!t.due) return 'none';
  if(t.due.getTime() < now.getTime()) return 'overdue';
  const dd = Math.round((startOfDay(t.due) - startOfDay(now)) / DAY);
  if(dd === 0) return 'today';
  if(dd === 1) return 'tomorrow';
  if(dd <= 7) return 'week';
  return 'later';
}
function dueLabel(t, now){
  const d = t.due;
  return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + (d.getFullYear() !== now.getFullYear() ? '.' + d.getFullYear() : '')
    + (t.hasTime ? ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : '');
}
function metaFor(t, now = nowTz()){
  if(t.status === 'done') return t.doneAt ? fmtDateTime(t.doneAt, now) : '';
  return (t.due ? `До: ${dueLabel(t, now)}. ` : '') + `Приоритет ${t.p}`;
}
function groupedActive(now = nowTz()){
  const groups = [];
  for(const [key, label] of SECTIONS){
    const items = state.tasks.filter(t => t.status !== 'done' && sectionOf(t, now) === key);
    if(!items.length) continue;
    items.sort((a, b) => {
      const byDate = state.settings?.sort !== 'priority';
      const dayOf = t => t.due ? startOfDay(t.due).getTime() : Infinity;
      if(byDate && dayOf(a) !== dayOf(b)) return dayOf(a) - dayOf(b);
      if(b.p !== a.p) return b.p - a.p;
      const ad = a.due ? a.due.getTime() : Infinity;
      const bd = b.due ? b.due.getTime() : Infinity;
      if(ad !== bd) return ad - bd;
      return a.id - b.id;
    });
    groups.push({ key, label, items });
  }
  return groups;
}
function activeFlat(now = nowTz()){
  return groupedActive(now).flatMap(g => g.items);
}
function numOf(t){ return t.num || ''; }

/* ───────────────────────── date-time control ───────────────────────── */
function dateTimeControl(opts = {}){
  const {
    initial = null,
    allowNoDue = false,
    minDays = 0,
    maxDays = 365,
    autoRollPast = false,
    onChange = null
  } = opts;

  const state = {
    days: 1,
    timeIndex: 40,
    allDay: false,
    noDue: false
  };

  function setFromDate(d){
    if(!d){
      state.noDue = allowNoDue;
      return;
    }
    state.noDue = false;
    const now = nowTz();
    const today = startOfDay(now);
    const target = startOfDay(d);
    let diff = Math.round((target - today) / DAY);
    diff = Math.max(minDays, Math.min(maxDays, diff));
    state.days = diff;
    if(d.getHours() === 23 && d.getMinutes() === 59){
      state.allDay = true;
      state.timeIndex = 95;
    } else {
      state.allDay = false;
      const total = d.getHours() * 60 + d.getMinutes();
      state.timeIndex = Math.max(0, Math.min(95, Math.round(total / 15)));
    }
  }

  if(initial){
    setFromDate(initial);
  } else {
    state.noDue = allowNoDue;
  }

  const el = document.createElement('div');
  el.className = 'dtc';

  let noDueBtn = null;
  if(allowNoDue){
    noDueBtn = document.createElement('button');
    noDueBtn.type = 'button';
    noDueBtn.className = 'dtc-nodue';
    noDueBtn.setAttribute('aria-pressed', String(state.noDue));
    noDueBtn.innerHTML = '<span>Без срока</span><span class="switch"><i></i></span>';
    noDueBtn.addEventListener('click', () => {
      state.noDue = !state.noDue;
      refresh(true);
    });
    el.appendChild(noDueBtn);
  }

  const readout = document.createElement('div');
  readout.className = 'dtc-readout';
  readout.innerHTML = `
    <div class="dtc-readout-main">
      <span class="dtc-date"></span>
      <span class="dtc-time"></span>
    </div>
    <div class="dtc-rel"></div>
    <div class="dtc-warn" hidden></div>
  `;
  const dateEl = readout.querySelector('.dtc-date');
  const timeEl = readout.querySelector('.dtc-time');
  const relEl = readout.querySelector('.dtc-rel');
  const warnEl = readout.querySelector('.dtc-warn');

  const timeSection = document.createElement('div');
  timeSection.className = 'dtc-section';
  timeSection.innerHTML = `
    <div class="dtc-row">
      <span class="dtc-label">время</span>
      <button type="button" class="dtc-allday" aria-pressed="false">весь день</button>
    </div>
    <div class="dtc-timeval"></div>
    <div class="range">
      <input type="range" min="0" max="95" step="1" aria-label="Время">
      <div class="range-ticks"></div>
      <div class="range-labels">
        <span style="left:0;transform:none">00</span>
        <span style="left:25%">06</span>
        <span style="left:50%">12</span>
        <span style="left:75%">18</span>
        <span style="right:0;left:auto;transform:none">24</span>
      </div>
    </div>
  `;
  const timeInput = timeSection.querySelector('input[type=range]');
  const timeValEl = timeSection.querySelector('.dtc-timeval');
  const allDayBtn = timeSection.querySelector('.dtc-allday');
  const ticksEl = timeSection.querySelector('.range-ticks');
  [0,24,48,72,95].forEach(v => {
    const i = document.createElement('i');
    i.style.left = `calc(12px + ${v / 95} * (100% - 24px))`;
    ticksEl.appendChild(i);
  });

  const daysSection = document.createElement('div');
  daysSection.className = 'dtc-section';
  daysSection.innerHTML = `
    <div class="dtc-row">
      <span class="dtc-label">день</span>
    </div>
    <div class="stepper">
      <button type="button" class="step-btn" data-step="-1" aria-label="Меньше дней">−</button>
      <div class="step-val"><b></b><span></span></div>
      <button type="button" class="step-btn" data-step="1" aria-label="Больше дней">+</button>
    </div>
    <div class="dtc-quick"></div>
  `;
  const stepMinus = daysSection.querySelector('[data-step="-1"]');
  const stepPlus = daysSection.querySelector('[data-step="1"]');
  const stepNum = daysSection.querySelector('.step-val b');
  const stepWord = daysSection.querySelector('.step-val span');
  const quickEl = daysSection.querySelector('.dtc-quick');

  const quickDays = [-1, 0, 1, 2, 3, 7].filter(d => d >= minDays && d <= maxDays);
  quickDays.forEach(d => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.days = d;
    b.textContent = d === 0 ? 'сегодня' : d === 1 ? 'завтра' : d === -1 ? 'вчера' : '+' + d;
    b.addEventListener('click', () => {
      state.days = d;
      refresh(true);
    });
    quickEl.appendChild(b);
  });

  el.append(readout, timeSection, daysSection);

  function formatTime(h, m){
    return pad(h) + ':' + pad(m);
  }
  function dayWord(n){
    return plural(Math.abs(n), ['день','дня','дней']);
  }
  function timeFromIndex(i){
    const total = i * 15;
    return { h: Math.floor(total / 60), m: total % 60 };
  }
  function computeRaw(){
    const now = nowTz();
    const base = startOfDay(now);
    const d = new Date(base);
    d.setDate(d.getDate() + state.days);
    if(state.allDay){
      d.setHours(23, 59, 0, 0);
    } else {
      const { h, m } = timeFromIndex(state.timeIndex);
      d.setHours(h, m, 0, 0);
    }
    return d;
  }
  function computeEffective(){
    const raw = computeRaw();
    const now = nowTz();
    let effective = new Date(raw);
    let rolled = false;
    if(autoRollPast && effective <= now){
      effective.setDate(effective.getDate() + 1);
      rolled = true;
    }
    return { raw, effective, rolled };
  }

  function refresh(fire){
    el.classList.toggle('is-nodue', state.noDue);
    if(allowNoDue && noDueBtn){
      noDueBtn.setAttribute('aria-pressed', String(state.noDue));
    }
    const disabled = state.noDue;
    timeInput.disabled = disabled || state.allDay;
    if(allDayBtn) allDayBtn.disabled = disabled;
    stepMinus.disabled = disabled;
    stepPlus.disabled = disabled;
    quickEl.querySelectorAll('button').forEach(b => b.disabled = disabled);

    if(allDayBtn){
      allDayBtn.setAttribute('aria-pressed', String(state.allDay));
    }
    const t = state.allDay ? { h:23, m:59 } : timeFromIndex(state.timeIndex);
    timeValEl.textContent = state.allDay ? '23:59' : formatTime(t.h, t.m);
    timeInput.value = String(state.timeIndex);

    const marks = [0,24,48,72,95];
    ticksEl.querySelectorAll('i').forEach((el, idx) => {
      el.classList.toggle('on', !state.allDay && Math.abs(state.timeIndex - marks[idx]) < 1);
    });

    const n = state.days;
    stepNum.textContent = String(Math.abs(n));
    stepWord.textContent = n < 0 ? dayWord(n) + ' назад' : dayWord(n);
    quickEl.querySelectorAll('button').forEach(b => {
      b.classList.toggle('on', +b.dataset.days === state.days);
    });

    const { effective, rolled } = computeEffective();
    const now = nowTz();
    if(state.noDue){
      dateEl.textContent = 'Без срока';
      timeEl.textContent = '';
      relEl.textContent = '';
      warnEl.hidden = true;
    } else {
      dateEl.textContent = fmtDateShort(effective, now);
      timeEl.textContent = formatTime(effective.getHours(), effective.getMinutes());
      relEl.textContent = fmtRel(effective, now);
      if(rolled){
        warnEl.hidden = false;
        warnEl.textContent = 'время сегодня уже прошло — сдвинется на завтра';
      } else {
        warnEl.hidden = true;
      }
    }

    if(fire) onChange?.();
  }

  timeInput.addEventListener('input', () => {
    state.timeIndex = +timeInput.value;
    state.allDay = false;
    refresh(true);
  });
  if(allDayBtn){
    allDayBtn.addEventListener('click', () => {
      state.allDay = !state.allDay;
      refresh(true);
    });
  }
  stepMinus.addEventListener('click', () => {
    state.days = Math.max(minDays, state.days - 1);
    refresh(true);
  });
  stepPlus.addEventListener('click', () => {
    state.days = Math.min(maxDays, state.days + 1);
    refresh(true);
  });

  refresh(false);

  return {
    el,
    getDate(){
      if(state.noDue) return null;
      return computeEffective().effective;
    },
    getHasTime(){
      if(state.noDue) return false;
      return !state.allDay;
    },
    setDate(d){
      setFromDate(d);
      refresh(true);
    },
    refresh: () => refresh(false)
  };
}

/* ───────────────────────── напоминания ───────────────────────── */
function reminderOptions(due, now = nowTz()){
  const out = [];
  if(due && due > now){
    const defs = [
      ['10 мин', 10],
      ['30 мин', 30],
      ['1 ч', 60],
      ['3 ч', 180],
      ['1 день', 1440],
      ['2 дня', 2880]
    ];
    defs.forEach(([label, mins]) => {
      const fire = new Date(due.getTime() - mins * MIN);
      if(fire > now && fire < due) out.push({ label, fire, offset: mins });
    });
    const morning = atTime(due, 9, 0);
    if(morning > now && morning < due) out.push({ label:'Утром', fire: morning, offset: -1 });
  } else {
    out.push({ label:'Через 1 ч', fire: addMinutes(now, 60) });
    out.push({ label:'Вечером', fire: eveningDate(now) });
    out.push({ label:'Завтра утром', fire: atTime(addDays(now, 1), 9, 0) });
  }
  return out;
}

/* ───────────────────────── список ───────────────────────── */
function ticks(p){
  let h = '';
  for(let i = 1; i <= 10; i++) h += '<i class="' + (i <= p ? 'on' : '') + '"></i>';
  return h;
}
/* ───────── шаги, ИИ, сводка, теги ───────── */
const stepsOf = t => (t.note || '').split('\n').map((l, i) => ({ l, i })).filter(x => /^[☐☑] /.test(x.l));
const tagsOf = t => t.title.toLowerCase().match(/#[\p{L}\p{N}_]+/gu) || [];
let tagFilter = null;

function stepsHTML(t){
  return stepsOf(t).map(({ l, i }) => `<div style="display:flex;gap:6px;margin-bottom:6px">
      <button class="btn" style="flex:1;text-align:left" data-step="${i}">${esc(l)}</button>
      <button class="btn" style="width:44px;flex:none" data-rename="${i}" aria-label="Переименовать шаг">✎</button>
      <button class="btn" style="width:44px;flex:none" data-del="${i}" aria-label="Удалить шаг">×</button></div>`).join('')
    + `<div style="display:flex;gap:6px;margin-bottom:6px">
      <input id="newStep" placeholder="Новый шаг" maxlength="200" style="flex:1;min-width:0;font-size:16px;padding:8px;background:transparent;color:inherit;border:1px solid var(--ink-3);border-radius:8px">
      <button class="btn" style="width:44px;flex:none" data-addstep="1" aria-label="Добавить шаг">+</button></div>
    <div class="chips"><button class="chip" data-ai="prio">ИИ: приоритет</button>${stepsOf(t).length ? '' : '<button class="chip" data-ai="split">ИИ: шаги</button>'}<button class="chip" data-ai="due">ИИ: срок</button></div>`;
}

/* изменить задачу и остаться в ее карточке */
async function change(t, request){
  try{
    await request();
    await refresh();
    const next = state.tasks.find(x => x.id === t.id && x.status === 'active');
    if(next && sheet.open) openSheet(next);
  }catch(e){ toast(e.message); }
}

async function runAi(t, el){
  const op = el.dataset.ai, before = el.textContent;
  el.disabled = true;
  el.textContent = 'Думаю...';
  await change(t, async () => {
    const r = await api(`tasks/${t.id}/ai`, 'POST', { version: t.version, op });
    if(!r.due) return;
    // срок применяется только после подтверждения
    const ok = await new Promise(done => {
      el.disabled = false;
      el.textContent = 'Применить: ' + fmtDateTime(toWall(r.due));
      el.removeAttribute('data-ai');
      el.onclick = ev => { ev.stopPropagation(); done(true); };
      sheet.addEventListener('close', () => done(false), { once: true });
    });
    if(ok) await api(`tasks/${t.id}`, 'PATCH', { version: t.version, dueAt: r.due, hasTime: true });
  });
  if(el.textContent === 'Думаю...'){ el.disabled = false; el.textContent = before; } // отказ или лимит
}

function bestTask(active, now){
  const urgency = t => { if(!t.due) return 0; const d = (t.due - now) / 864e5; return d < 0 ? 10 : d <= 1 ? 6 : d <= 3 ? 3 : d <= 7 ? 1 : 0; };
  return [...active].sort((a, b) => b.p + urgency(b) - a.p - urgency(a))[0];
}
function summary(active, now){
  const week = addDays(startOfDay(now), -((now.getDay() + 6) % 7));
  const done = state.tasks.filter(t => t.status === 'done' && t.doneAt >= week).length;
  const late = active.filter(t => t.due && t.due < now).length;
  const best = bestTask(active, now);
  const box = document.createElement('div');
  box.innerHTML = `<div class="sec">За неделю выполнено: ${done}${late ? ` · просрочено: ${late}` : ''}</div>`
    + (best ? `<button class="btn" style="text-align:left">Сейчас: ${esc(best.title)}</button>` : '');
  if(best) box.lastChild.onclick = () => openSheet(best);
  box.firstChild.onclick = openStats;
  box.firstChild.textContent += ' · статистика ›';
  const tags = [...new Set(active.flatMap(tagsOf))];
  if(tagFilter && !tags.includes(tagFilter)) tagFilter = null;
  if(tags.length){
    const chips = document.createElement('div');
    chips.className = 'chips';
    chips.style.marginTop = '10px';
    chips.append(...tags.map(tag => {
      const b = document.createElement('button');
      b.className = 'chip' + (tag === tagFilter ? ' on' : '');
      b.textContent = tag;
      b.onclick = () => { tagFilter = tag === tagFilter ? null : tag; renderList(); };
      return b;
    }));
    box.append(chips);
  }
  return box;
}

function openSheetWith(html){
  sheet.querySelector('.sheet-body').innerHTML = '<div class="sheet-handle"></div>' + html;
  if(!sheet.open) sheet.showModal();
}
function openDone(t){
  sheetTask = t;
  openSheetWith(`<div class="sheet-title">${esc(t.title)}</div>
    <p style="white-space:pre-wrap">${esc(t.note || '')}</p>
    <button class="btn ok" data-restore="1">Вернуть в активные</button>
    <button class="btn" data-purge="1">Удалить</button>`);
}
function openStats(){
  const now = nowTz();
  const week = addDays(startOfDay(now), -((now.getDay() + 6) % 7));
  const done = state.tasks.filter(t => t.status === 'done' && t.doneAt >= week);
  const counts = [0,1,2,3,4,5,6].map(i => done.filter(t => +startOfDay(t.doneAt) === +addDays(week, i)).length);
  const max = Math.max(1, ...counts);
  const dated = done.filter(t => t.due);
  const late = state.tasks.filter(t => t.status !== 'done' && t.due && t.due < now).length;
  openSheetWith(`<div class="sheet-title">Эта неделя</div>
    <div class="bars">${counts.map((n, i) => `<span>${n || ''}<i style="height:${n / max * 60}px"></i>${['пн','вт','ср','чт','пт','сб','вс'][i]}</span>`).join('')}</div>
    <p>Выполнено: ${done.length}<br>Вовремя: ${dated.filter(t => t.doneAt <= t.due).length} из ${dated.length}<br>Сейчас просрочено: ${late}</p>
    <button class="btn" data-review="1">ИИ-обзор</button>`);
}

function taskRow(t, num, done = false){
  const li = document.createElement('li');
  li.className = 'task' + (done ? ' done' : '');
  const now = nowTz();
  li.innerHTML = `
    <span class="num">${num ? num + ':' : ''}</span>
    <span>
      <span class="title${t.p >= 8 ? ' hi' : ''}">${esc(t.title)}</span>
      <span class="meta${sectionOf(t, now) === 'overdue' ? ' alarm' : ''}">${esc(metaFor(t, now))}${t.repeat && !done ? ' · повтор' : ''}${stepsOf(t).length ? ` · ${stepsOf(t).filter(x => x.l[0] === '☑').length}/${stepsOf(t).length}` : ''}</span>
    </span>
    <span class="prio">${ticks(t.p)}</span>
    ${stepsOf(t).length ? `<span class="subs">${stepsOf(t).map(({ l, i }) => `<button type="button" data-sub="${i}"${done ? ' disabled' : ''}>${esc(l)}</button>`).join('')}</span>` : ''}`;
  li.addEventListener('click', e => {
    const sub = e.target.closest('[data-sub]');
    if(!sub) return done ? openDone(t) : openSheet(t);
    const lines = t.note.split('\n'), i = +sub.dataset.sub;
    lines[i] = (lines[i][0] === '☐' ? '☑' : '☐') + lines[i].slice(1);
    act(() => api(`tasks/${t.id}`, 'PATCH', { version: t.version, note: lines.join('\n') }));
  });
  return li;
}
let listView = 'all';
$('#search').addEventListener('input', () => renderList());
$('#viewChips').addEventListener('click', e => {
  const v = e.target.dataset.v;
  if(!v) return;
  listView = v;
  $$('#viewChips button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  renderList();
});
function inView(t, now){
  if(listView === 'all') return true;
  return !!t.due && t.due < addDays(startOfDay(now), listView === 'today' ? 1 : 7);
}
function plainList(root, tasks){
  const ul = document.createElement('ul');
  ul.className = 'tasks';
  tasks.forEach(t => ul.appendChild(taskRow(t, t.status === 'done' ? null : t.num, t.status === 'done')));
  root.appendChild(ul);
}

function renderList(){
  const root = $('#taskList');
  root.innerHTML = '';
  const now = nowTz();
  const groups = groupedActive(now);
  const active = activeFlat(now);
  $('#viewCount').textContent = active.length ? `(${active.length})` : '';

  const q = $('#search').value.trim().toLowerCase();
  if(q){
    const found = state.tasks.filter(t => `${t.title} ${t.note || ''}`.toLowerCase().includes(q));
    if(found.length) plainList(root, found);
    else root.innerHTML = '<p class="empty">Ничего не найдено</p>';
    return;
  }
  if(!active.length){
    root.innerHTML = '<p class="empty">Пусто. Добавьте задачу строкой <code>сделать дз до пятницы</code>.</p>';
  } else {
    root.appendChild(summary(active, now));
    groups.forEach(all => {
      const g = { ...all, items: all.items.filter(t => inView(t, now) && (!tagFilter || tagsOf(t).includes(tagFilter))) };
      if(!g.items.length) return;
      const sec = document.createElement('div');
      sec.className = 'sec' + (g.key === 'overdue' ? ' alarm' : '');
      sec.innerHTML = `${esc(g.label)}<span class="n">${g.items.length}</span>`;
      root.appendChild(sec);
      const ul = document.createElement('ul');
      ul.className = 'tasks';
      g.items.forEach(t => ul.appendChild(taskRow(t, t.num)));
      root.appendChild(ul);
    });
  }

  const done = state.tasks.filter(t => t.status === 'done' && t.doneAt >= startOfDay(now))
    .sort((a, b) => (b.doneAt?.getTime() || 0) - (a.doneAt?.getTime() || 0));
  if(done.length){
    const det = document.createElement('details');
    det.className = 'done-block';
    const sum = document.createElement('summary');
    sum.textContent = `Выполнено (${done.length})`;
    det.appendChild(sum);
    const ul = document.createElement('ul');
    ul.className = 'tasks';
    done.forEach(t => ul.appendChild(taskRow(t, null, true)));
    det.appendChild(ul);
    root.appendChild(det);
  }
}

/* ───────────────────────── sheet ───────────────────────── */
const sheet = $('#sheet');
let sheetTask = null;

function sheetMainHTML(t){
  const now = nowTz();
  return `
    <div class="sheet-handle"></div>
    <div class="sheet-head">
      <span class="num">${numOf(t) ? numOf(t) + ':' : ''}</span>
      <span class="title">${esc(t.title)}</span>
    </div>
    <div class="sheet-meta">${esc(metaFor(t, now))}</div>
    <div class="sheet-actions">
      ${stepsHTML(t)}
      <button class="btn ok" data-action="done">Выполнено</button>
      <div class="row2">
        <button class="btn" data-action="postpone">Перенести</button>
        <button class="btn" data-action="remind">Напомнить</button>
      </div>
      <div class="row2">
        <button class="btn" data-action="priority">Приоритет</button>
        <button class="btn" data-action="edit">Изменить</button>
      </div>
      ${t.due ? '<button class="btn" data-action="ics">В календарь (.ics в чат)</button>' : ''}
      <button class="btn danger" data-action="delete">Удалить</button>
    </div>`;
}

function openSheet(t, mode = 'main'){
  sheetTask = t;
  const body = sheet.querySelector('.sheet-body');
  body.innerHTML = '';
  if(mode === 'main'){
    body.innerHTML = sheetMainHTML(t);
  } else if(mode === 'priority'){
    body.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-title">Приоритет</div>
      <div class="pgrid" style="margin:0 0 12px">
        ${Array.from({ length: 10 }, (_, i) => {
          const n = i + 1;
          return `<button type="button" class="${n === t.p ? 'on' : ''}" data-priority="${n}">${n}</button>`;
        }).join('')}
      </div>
      <button class="btn" data-action="back">Назад</button>`;
  } else if(mode === 'postpone'){
    renderPostpone(body, t);
  } else if(mode === 'remind'){
    renderRemind(body, t);
  }
  if(!sheet.open){
    sheet.showModal();
    $('#app').classList.add('modal-open');
  }
}
sheet.addEventListener('close', () => { $('#app').classList.remove('modal-open'); document.body.append($('#toast')); });

/* шторку можно стянуть вниз за ползунок или заголовок */
let drag = null;
sheet.addEventListener('pointerdown', e => {
  if(!e.target.closest('.sheet-handle,.sheet-head,.sheet-title')) return;
  drag = { y: e.clientY, dy: 0 };
  sheet.setPointerCapture(e.pointerId);
});
sheet.addEventListener('pointermove', e => {
  if(!drag) return;
  drag.dy = Math.max(0, e.clientY - drag.y);
  sheet.style.transform = `translateY(${drag.dy}px)`;
});
const endDrag = e => {
  if(!drag) return;
  if(e.type === 'pointerup' && drag.dy > 80) sheet.close();
  drag = null;
  sheet.style.transform = '';
};
sheet.addEventListener('pointerup', endDrag);
sheet.addEventListener('pointercancel', endDrag);
/* пока шторка открыта, Telegram не должен сворачивать приложение свайпом */
new MutationObserver(() => sheet.open ? tg?.disableVerticalSwipes?.() : tg?.enableVerticalSwipes?.())
  .observe(sheet, { attributes: true, attributeFilter: ['open'] });

/* ───────── плюсик снизу ───────── */
$('#fab').addEventListener('click', () => {
  openSheetWith(`<div class="sheet-title">Новая задача</div>
    <form id="quickForm"><input class="in" id="quick" placeholder="дз до пятницы" autocomplete="off" enterkeyhint="send" maxlength="1000" required><button class="btn ok">Добавить</button></form>
    <button class="btn" data-form="1" style="width:100%;margin-top:6px">Полная форма</button>`);
  $('#quick').focus();
  $('#quickForm').onsubmit = async e => {
    e.preventDefault();
    const text = $('#quick').value.trim();
    if(text && await act(() => api('tasks', 'POST', { text }), 'Записано')) sheet.close();
  };
});
/* поднимаем шторку над клавиатурой */
window.visualViewport?.addEventListener('resize', () => {
  sheet.style.marginBottom = Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop) + 'px';
});
let lastTop = 0;
$('#content').addEventListener('scroll', e => {
  const c = e.currentTarget;
  const top = Math.min(c.scrollTop, c.scrollHeight - c.clientHeight); // без отскока iOS
  if(top > 8 && Math.abs(top - lastTop) < 8) return;
  $('#fab').classList.toggle('off', top > 8 && top > lastTop);
  lastTop = top;
}, { passive: true });

sheet.addEventListener('click', e => {
  const ctl = e.target.closest('[data-step],[data-del],[data-addstep],[data-ai],[data-rename],[data-restore],[data-review],[data-form],[data-purge]');
  if(ctl){
    const t = sheetTask;
    if(ctl.dataset.form){ sheet.close(); openTask(null); return; }
    if(ctl.dataset.purge){
      if(!ctl.dataset.sure){ ctl.dataset.sure = 1; ctl.textContent = 'Точно удалить?'; return; }
      sheet.close(); act(() => api(`tasks/${t.id}/purge`, 'POST', {}), 'Удалено'); return;
    }
    if(ctl.dataset.review){
      ctl.disabled = true;
      api('review', 'POST', {}).then(r => { ctl.replaceWith(Object.assign(document.createElement('p'), { textContent: r.text })); })
        .catch(err => { ctl.disabled = false; toast(err.message); });
      return;
    }
    if(ctl.dataset.restore){ sheet.close(); act(() => api(`tasks/${t.id}/restore`, 'POST', {}), 'Возвращено'); return; }
    if(ctl.dataset.rename){
      const input = sheet.querySelector('#newStep');
      input.value = t.note.split('\n')[+ctl.dataset.rename].slice(2);
      input.dataset.edit = ctl.dataset.rename;
      input.focus();
      return;
    }
    if(ctl.dataset.ai){ runAi(t, ctl); return; }
    const lines = (t.note || '').split('\n').filter((l, i, a) => a.length > 1 || l);
    if(ctl.dataset.del) lines.splice(+ctl.dataset.del, 1);
    else if(ctl.dataset.step){
      const i = +ctl.dataset.step;
      lines[i] = (lines[i][0] === '☐' ? '☑' : '☐') + lines[i].slice(1);
    } else {
      const text = sheet.querySelector('#newStep').value.trim();
      if(!text) return;
      const at = sheet.querySelector('#newStep').dataset.edit;
      if(at) lines[+at] = lines[+at].slice(0, 2) + text;
      else lines.push('☐ ' + text);
    }
    change(t, () => api(`tasks/${t.id}`, 'PATCH', { version: t.version, note: lines.join('\n') }));
    return;
  }
  if(e.target === sheet){
    const r = sheet.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right &&
                   e.clientY >= r.top && e.clientY <= r.bottom;
    if(!inside) sheet.close();
    return;
  }
  const el = e.target.closest('[data-action],[data-priority]');
  if(!el) return;
  const t = sheetTask;
  if(!t) return;
  const action = el.dataset.action;

  if(action === 'back'){ openSheet(t, 'main'); return; }
  if(action === 'ics'){ sheet.close(); send('export', 'POST', { format:'ics', taskId: t.id }, 'Файл отправлен в чат').catch(err => toast(err.message)); return; }
  if(action === 'done'){ sheet.close(); completeTask(t); return; }
  if(action === 'delete'){ sheet.close(); deleteTask(t); return; }
  if(action === 'edit'){ sheet.close(); openTask(t); return; }
  if(action === 'postpone'){ openSheet(t, 'postpone'); return; }
  if(action === 'remind'){ openSheet(t, 'remind'); return; }
  if(action === 'priority'){ openSheet(t, 'priority'); return; }
  if(el.dataset.priority){
    sheet.close();
    const priority = +el.dataset.priority;
    act(() => api('tasks/' + t.id, 'PATCH', { version: t.version, priority }), 'Приоритет ' + priority);
  }
});

function renderPostpone(body, t){
  const now = nowTz();
  const initial = (t.due && t.due > now) ? t.due : addMinutes(now, 60);

  const control = dateTimeControl({
    initial,
    allowNoDue: false,
    minDays: 0,
    maxDays: 365,
    autoRollPast: true
  });

  const handle = document.createElement('div');
  handle.className = 'sheet-handle';
  const title = document.createElement('div');
  title.className = 'sheet-title';
  title.textContent = 'Перенести';

  const row = document.createElement('div');
  row.className = 'row2';
  const backBtn = document.createElement('button');
  backBtn.type = 'button'; backBtn.className = 'btn'; backBtn.textContent = 'Назад';
  const okBtn = document.createElement('button');
  okBtn.type = 'button'; okBtn.className = 'btn primary'; okBtn.textContent = 'Перенести';
  row.append(backBtn, okBtn);
  const actions = document.createElement('div');
  actions.className = 'sheet-actions';
  actions.appendChild(row);

  backBtn.addEventListener('click', () => openSheet(t, 'main'));
  okBtn.addEventListener('click', () => {
    const d = control.getDate();
    if(!d) return;
    sheet.close();
    act(() => api('tasks/' + t.id, 'PATCH', { version: t.version, dueAt: fromWall(d), hasTime: control.getHasTime() }), 'Перенесено на ' + fmtDateTime(d));
  });

  body.append(handle, title, control.el, actions);
}

function renderRemind(body, t){
  const now = nowTz();
  const handle = document.createElement('div');
  handle.className = 'sheet-handle';
  const title = document.createElement('div');
  title.className = 'sheet-title';
  title.textContent = 'Напомнить за';

  const chips = document.createElement('div');
  chips.className = 'chips';

  const listWrap = document.createElement('div');
  listWrap.className = 'rem-list';

  const actions = document.createElement('div');
  actions.className = 'sheet-actions';
  const row = document.createElement('div');
  row.className = 'row2';
  const backBtn = document.createElement('button');
  backBtn.type = 'button'; backBtn.className = 'btn'; backBtn.textContent = 'Назад';
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button'; doneBtn.className = 'btn primary'; doneBtn.textContent = 'Готово';
  row.append(backBtn, doneBtn);
  actions.appendChild(row);

  body.append(handle, title, chips, listWrap, actions);

  function renderList(){
    listWrap.innerHTML = '';
    const rems = (t.reminders || []).slice().sort((a,b) => a.at - b.at);
    rems.forEach(r => {
      const item = document.createElement('div');
      item.className = 'rem-item';
      const left = document.createElement('span');
      const time = document.createElement('span');
      time.className = 'rem-time';
      time.textContent = fmtDateTime(r.at);
      const sub = document.createElement('span');
      sub.className = 'rem-sub';
      sub.textContent = r.label || '';
      left.append(time, sub);
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del';
      del.setAttribute('aria-label', 'Удалить напоминание');
      del.textContent = '×';
      del.addEventListener('click', () => {
        const idx = t.reminders.indexOf(r);
        if(idx >= 0){ t.reminders.splice(idx, 1); renderList(); }
      });
      item.append(left, del);
      listWrap.appendChild(item);
    });
  }

  const opts = reminderOptions(t.due, now);
  if(!opts.length){
    const msg = document.createElement('p');
    msg.className = 'empty';
    msg.textContent = 'Срок уже наступил — напоминание не поставить.';
    chips.appendChild(msg);
  } else {
    opts.forEach(o => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = o.label;
      b.addEventListener('click', () => {
        const currentNow = nowTz();
        if(o.fire <= currentNow){ toast('Это время уже прошло'); return; }
        t.reminders = t.reminders || [];
        if(t.reminders.some(r => +r.at === +o.fire)){ toast('Уже добавлено'); return; }
        t.reminders.push({ at: o.fire, label: o.label, offset: o.offset ?? null });
        renderList();
        toast('Напоминание добавлено');
      });
      chips.appendChild(b);
    });
  }

  backBtn.addEventListener('click', () => openSheet(t, 'main'));
  doneBtn.addEventListener('click', () => { sheet.close(); act(() => saveReminders(t, t.reminders || []), 'Напоминания сохранены'); });
  renderList();
}

/* ───────────────────────── действия ───────────────────────── */
function completeTask(t){ act(() => api(`tasks/${t.id}/done`, 'POST', { version: t.version }), 'Выполнено'); }
function deleteTask(t){ act(() => api(`tasks/${t.id}`, 'DELETE', { version: t.version }), 'Удалено'); }

/* ───────────────────────── форма задачи ───────────────────────── */
let formState = {};

function buildPgrid(){
  const pgrid = $('#pgrid');
  pgrid.innerHTML = '';
  for(let i = 1; i <= 10; i++){
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = i;
    b.addEventListener('click', () => {
      $$('#pgrid button').forEach(x => x.classList.remove('on'));
      b.classList.add('on');
    });
    pgrid.appendChild(b);
  }
}

function openTask(t){
  const now = nowTz();
  $('#taskTitle').value = t ? t.title : '';
  $('#taskNote').value = t ? (t.note || '') : '';
  const rep = $('#taskRepeat');
  rep.querySelectorAll('[data-custom]').forEach(o => o.remove());
  if(t?.repeat && ![...rep.options].some(o => o.value === t.repeat)){
    const [unit, n] = t.repeat.split(':');
    rep.add(new Option(`Каждые ${n} ${unit === 'day' ? 'дн' : unit === 'week' ? 'нед' : 'мес'}`, t.repeat));
    rep.lastChild.dataset.custom = '1';
  }
  rep.value = t?.repeat || '';
  const p = t ? t.p : 5;
  $$('#pgrid button').forEach(b => b.classList.toggle('on', +b.textContent === p));

  const initialDue = t && t.due ? t.due : null;
  let pendingReminders = t && t.reminders ? t.reminders.map(r => ({ ...r })) : [];

  const dueControl = dateTimeControl({
    initial: initialDue,
    allowNoDue: true,
    minDays: -30,
    maxDays: 365,
    autoRollPast: false,
    onChange: () => { formState.dueTouched = true; renderFormReminders(); }
  });

  const dueSlot = $('#dueSlot');
  dueSlot.innerHTML = '';
  dueSlot.appendChild(dueControl.el);

  function renderFormReminders(){
    const slot = $('#remSlot');
    slot.innerHTML = '';
    const due = dueControl.getDate();
    const currentNow = nowTz();
    const opts = reminderOptions(due, currentNow);
    const chips = document.createElement('div');
    chips.className = 'chips';
    opts.forEach(o => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = o.label;
      b.addEventListener('click', () => {
        if(o.fire <= nowTz()){ toast('Это время уже прошло'); return; }
        if(pendingReminders.some(r => +r.at === +o.fire)){ toast('Уже добавлено'); return; }
        pendingReminders.push({ at: o.fire, label: o.label, offset: o.offset ?? null });
        renderFormReminders();
        toast('Напоминание добавлено');
      });
      chips.appendChild(b);
    });
    slot.appendChild(chips);

    const listWrap = document.createElement('div');
    listWrap.className = 'rem-list';
    pendingReminders.slice().sort((a,b) => a.at - b.at).forEach(r => {
      const item = document.createElement('div');
      item.className = 'rem-item';
      const left = document.createElement('span');
      const time = document.createElement('span');
      time.className = 'rem-time';
      time.textContent = fmtDateTime(r.at);
      const sub = document.createElement('span');
      sub.className = 'rem-sub';
      sub.textContent = r.label || '';
      left.append(time, sub);
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del';
      del.setAttribute('aria-label', 'Удалить напоминание');
      del.textContent = '×';
      del.addEventListener('click', () => {
        const idx = pendingReminders.indexOf(r);
        if(idx >= 0){ pendingReminders.splice(idx, 1); renderFormReminders(); }
      });
      item.append(left, del);
      listWrap.appendChild(item);
    });
    slot.appendChild(listWrap);
  }

  renderFormReminders();

  formState = {
    task: t || null,
    dueControl,
    getPendingReminders: () => pendingReminders
  };

  go('task', { title: t ? 'Задача' : 'Новая задача', count: t && numOf(t) ? '№' + numOf(t) : '' });
}

async function saveForm(){
  if(!formState.dueControl) return;
  const title = $('#taskTitle').value.trim();
  if(!title){ toast('Введите название'); return; }
  const t = formState.task;
  const due = formState.dueControl.getDate();
  const body = { title, priority: +($('#pgrid button.on')?.textContent || 5), note: $('#taskNote').value.trim(), repeat: $('#taskRepeat').value || null };
  if(!t || formState.dueTouched) Object.assign(body, { dueAt: due ? fromWall(due) : null, hasTime: formState.dueControl.getHasTime() });
  // напоминания «за N» сдвигаются вместе со сроком
  const rems = formState.getPendingReminders().map(r => (formState.dueTouched && due && r.offset != null)
    ? { ...r, at: r.offset === -1 ? atTime(due, 9) : addMinutes(due, -r.offset) } : r).filter(r => r.at > nowTz());
  const control = formState.dueControl;
  formState.dueControl = null;
  const ok = await act(async () => {
    const saved = t ? await api('tasks/' + t.id, 'PATCH', { version: t.version, ...body }) : await api('tasks', 'POST', body);
    await saveReminders(saved, rems);
  }, 'Сохранено');
  if(ok) go('list');
  else formState.dueControl = control;
}
$('#mainbtn').addEventListener('click', saveForm);

/* ───────────────────────── композер ───────────────────────── */
const cmd = $('#cmd');
const gloss = $('#gloss');
let glossTimer;
function updateGloss(){
  clearTimeout(glossTimer);
  const text = cmd.value.trim();
  if(!text || text.startsWith('/')){ gloss.classList.remove('on'); return; }
  glossTimer = setTimeout(async () => {
    const p = await api('parse', 'POST', { text }).catch(() => null);
    if(!p || text !== cmd.value.trim()) return;
    const due = p.dueAt ? fmtDateTime(toWall(p.dueAt)) : '';
    const prio = p.priority ?? state.settings?.priority ?? 5;
    $('#glossList').innerHTML = `<dt>срок</dt><dd>${esc(due || 'нет')}</dd><dt>приоритет</dt><dd>${prio}</dd><dt>название</dt><dd>${esc(p.title) || '—'}</dd>`;
    $('#glossRes').innerHTML = `<span class="t">${esc(p.title || text)}</span>`;
    $('#glossWarn').textContent = p.error ? 'проверьте дату' : p.past ? 'это время уже прошло' : '';
    gloss.classList.add('on');
  }, 250);
}
cmd.addEventListener('input', updateGloss);
cmd.addEventListener('focus', updateGloss);
$('#cmdForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = cmd.value.trim();
  if(!text) return;
  if(text.startsWith('/')){ if(await runCommand(text)){ cmd.value = ''; cmd.blur(); } return; }
  if(await act(() => api('tasks', 'POST', { text }), 'Записано')){
    cmd.value = ''; gloss.classList.remove('on'); cmd.blur();
  }
});
async function runCommand(text){
  const [head, ...rest] = text.split(/\s+/);
  const open = { '/menu':'settings', '/archive':'archive' }[head];
  if(open){ go(open); return true; }
  if(head === '/help'){ openHelp(false); return true; }
  if(head === '/stats'){ openStats(); return true; }
  if(head === '/today' || head === '/week' || head === '/tasks'){
    listView = head === '/tasks' ? 'all' : head.slice(1);
    tagFilter = rest[0]?.toLowerCase() || null;
    $$('#viewChips button').forEach(b => b.classList.toggle('on', b.dataset.v === listView));
    renderList(); return true;
  }
  if(head === '/next'){
    const best = bestTask(activeFlat(), nowTz());
    best ? openSheet(best) : toast('Задач нет');
    return true;
  }
  const one = !rest.length && head.match(/^\/(\d+)$/);
  if(one){
    const t = state.tasks.find(x => x.status === 'active' && x.num === +one[1]);
    t ? openSheet(t) : toast('Нет задачи с таким номером');
    return !!t;
  }
  try{
    const res = await api('command', 'POST', { text });
    await refresh();
    toast(res.message, res.undoId && (() => act(() => api('undo', 'POST', { undoId: res.undoId }))));
    return true;
  }catch(e){ toast(e.message); return false; }
}
const FAQ = [
  ['Как добавить задачу?', 'Напишите в строку «купить билеты завтра в 18» и нажмите ↑. В чате «+» не обязателен, это настраивается.'],
  ['Приоритет и теги', 'Число 1-10 в начале или !8 задают приоритет. Слова вида #физика становятся тегами.'],
  ['Сроки и повторы', 'Понимаются «завтра», «пт 18:00», «через 2 дня», «каждую неделю».'],
  ['Функции ИИ', 'Включите ИИ в настройках. В карточке задачи: приоритет, шаги, срок. В статистике: обзор недели. Текст уходит в Gemini.'],
  ['Шаги задачи', 'В карточке: + добавить, ✎ переименовать, × удалить, нажатие на шаг отмечает его.'],
  ['Команды', '/3 done, /3 del, /3 p 8, /3 до пт, /3 text ..., /3 rem 1ч, /1,4 done, /undo, /today, /week, /next, /stats.'],
  ['Как добавить на экран «Домой»?', 'Откройте адрес приложения в обычном браузере, не внутри Telegram: ' + esc(location.origin + location.pathname) + '<br><br><b>Android (Chrome):</b> меню ⋮, затем «Установить приложение» или «Добавить на главный экран».<br><br><b>iPhone, iPad (Safari):</b> кнопка «Поделиться», затем «На экран Домой» и «Добавить».<br><br>После установки откройте значок получите в боте код (/login) и введите его.'],
  ['Архив', 'Хранит выполненное за 30 дней. Задачу можно вернуть или удалить.']
];
function openHelp(create){
  openSheetWith(`<div class="sheet-title">${create ? 'Как создать задачу' : 'Справка'}</div>
    <div class="faq">${(create ? FAQ.slice(0, 3) : FAQ).map(([q, a], i) => `<details${create && !i ? ' open' : ''}><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
    ${create ? '<button class="btn ok" data-form="1">Открыть полную форму</button>' : ''}`);
}
$('#newTaskBtn').addEventListener('click', () => openHelp(true));
$('#helpBtn').addEventListener('click', () => openHelp(false));
$('#searchBtn').addEventListener('click', () => {
  go('list');
  const s = $('#search');
  s.hidden = !s.hidden;
  if(s.hidden){ s.value = ''; renderList(); } else s.focus();
});
sheet.addEventListener('keydown', e => {
  if(e.key === 'Enter' && e.target.id === 'newStep'){ e.preventDefault(); sheet.querySelector('[data-addstep]').click(); }
});

/* ───────────────────────── настройки ───────────────────────── */
const SETTINGS = [
  ['tz','Часовой пояс', [Intl.DateTimeFormat().resolvedOptions().timeZone]],
  ['endOfDay','Конец дня', ['23:59','21:00','18:00']],
  ['priority','Приоритет по умолчанию', [1,2,3,4,5,6,7,8,9,10]],
  ['quiet','Тихие часы', [null,'23-08','22-07','00-09']],
  ['digest','Утренняя сводка', [null,'07:00','08:30','10:00']],
  ['review','Вечерний разбор', [null,'19:00','21:00','22:00']],
  ['weekly','Обзор недели (вс)', [false,true]],
  ['sort','Сортировка в чате', ['date','priority'], { date:'по сроку', priority:'по приоритету' }],
  ['compact','Компактный список', [true,false]],
  ['deleteMsgs','Удалять мои сообщения', [true,false]],
  ['plain','Добавлять в чате без «+»', [true,false]],
  ['reminders','Напоминания для новых задач', [[],[10],[60],[1440],[10,60],[10,1440],[60,1440],[10,60,1440]]],
  ['ai','ИИ (текст уходит третьей стороне)', [false,true]]
];
async function renderSettings(){
  state.settings ??= await api('settings');
  const show = (v, names) => esc(Array.isArray(v) ? v.map(offsetLabel).join(', ') || 'нет'
    : names?.[v] ?? (v === true ? 'вкл' : v === false ? 'выкл' : v ?? 'нет'));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  $('.settings').replaceChildren(...SETTINGS.map(([key, label, opts, names]) => {
    const li = document.createElement('li');
    let v = state.settings[key];
    if(Array.isArray(v)) v = [...v].sort((a, b) => a - b);
    let list = key === 'tz' ? (Intl.supportedValuesOf?.('timeZone') || opts) : opts;
    if(!list.some(o => same(o, v))) list = [v, ...list];
    li.innerHTML = `<span>${label}</span><select>${list.map((o, i) => `<option value="${i}"${same(o, v) ? ' selected' : ''}>${show(o, names)}</option>`).join('')}</select>`;
    li.lastChild.onchange = async e => {
      try{ state.settings = await api('settings', 'PATCH', { [key]: list[+e.target.value] }); await refresh(); toast('Сохранено'); }
      catch(err){ toast(err.message); renderSettings(); }
    };
    return li;
  }), ...ACTIONS.filter(a => !(inTg && a[0] === 'Выйти')).map(([label, value, run]) => {
    const li = document.createElement('li');
    li.innerHTML = `<span>${label}</span><button>${value}</button>`;
    li.lastChild.disabled = !run;
    if(run) li.lastChild.onclick = () => run().catch(e => toast(e.message));
    return li;
  }));
}

const send = async (path, method, body, message) => { await api(path, method, body); toast(message); };
function importFile(){
  const input = Object.assign(document.createElement('input'), { type:'file', accept:'.json,.txt' });
  input.onchange = async () => {
    try{
      const { added } = await api('import', 'POST', JSON.parse(await input.files[0].text()));
      await refresh();
      toast('Добавлено задач: ' + added);
    }catch(e){ toast(e instanceof SyntaxError ? 'Это не JSON' : e.message); }
  };
  input.click();
  return Promise.resolve();
}
const ACTIONS = [
  ['Ссылка подписки', 'получить', () => send('calendar/link', 'POST', undefined, 'Ссылка отправлена в чат')],
  ['Отозвать ссылку', 'отозвать', () => send('calendar/link', 'DELETE', undefined, 'Ссылка отозвана')],
  ['Файл календаря', '.ics в чат', () => send('export', 'POST', { format:'ics' }, 'Файл отправлен в чат')],
  ['Экспорт JSON', 'в чат', () => send('export', 'POST', { format:'json' }, 'Файл отправлен в чат')],
  ['Импорт JSON', 'выбрать файл', importFile],
  ['Архив за неделю', 'в чат', () => send('export', 'POST', { format:'json', days: 7 }, 'Файл отправлен в чат')],
  ['Архив за месяц', 'в чат', () => send('export', 'POST', { format:'json', days: 30 }, 'Файл отправлен в чат')],
  ['Удалить все данные', 'удалить', async () => {
    openSheetWith(`<div class="sheet-title">Удалить все задачи и настройки без восстановления?</div><button class="btn danger" id="wipeYes">Да, удалить</button>`);
    $('#wipeYes').onclick = () => { sheet.close(); api('wipe', 'POST', { confirm: true }).then(() => { store.set(TOKEN_KEY, null); inTg ? tg.close() : location.reload(); }).catch(e => toast(e.message)); };
  }],
  ['Язык', 'русский'],
  ['Выйти', 'выйти', async () => { await api('auth/logout', 'POST', {}); store.set(TOKEN_KEY, null); location.reload(); }]
];

/* ───────────────────────── календарь ───────────────────────── */
const MONTHS = ['Январь','Февраль','Март','Апрель','Май','Июнь',
                'Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
let calOffset = 0;

function showDay(date){
  calDay = date;
  let box = $('#calList');
  if(!box){
    box = Object.assign(document.createElement('div'), { id: 'calList' });
    $('#calGrid').after(box);
  }
  const list = state.tasks.filter(t => t.due && +startOfDay(t.due) === +date);
  box.innerHTML = `<div class="sec">${date.getDate()}.${String(date.getMonth() + 1).padStart(2, '0')}<span class="n">${list.length}</span></div>`;
  plainList(box, list);
  const form = document.createElement('form');
  form.innerHTML = '<input class="in" placeholder="Новая задача на этот день" enterkeyhint="send" maxlength="500"><button class="btn ok">Добавить</button>';
  form.onsubmit = e => {
    e.preventDefault();
    const title = form.firstChild.value.trim();
    if(title) act(() => api('tasks', 'POST', { title, priority: state.settings?.priority ?? 5, dueAt: fromWall(atTime(date, 23, 59)), hasTime: false }), 'Записано');
  };
  box.append(form);
}
let calDay = null;

function renderCalendar(){
  showDay(calDay || startOfDay(nowTz()));
  const grid = $('#calGrid');
  grid.innerHTML = '';
  const base = nowTz();
  const d = new Date(base.getFullYear(), base.getMonth() + calOffset, 1);
  const y = d.getFullYear(), m = d.getMonth();
  $('#calMonth').textContent = MONTHS[m] + ' ' + y;
  $('#calMonth').onclick = () => { calOffset = 0; calDay = null; renderCalendar(); };

  ['пн','вт','ср','чт','пт','сб','вс'].forEach(w => {
    const el = document.createElement('div');
    el.className = 'dow'; el.textContent = w; grid.appendChild(el);
  });

  const first = new Date(y, m, 1);
  const startDow = (first.getDay() + 6) % 7;
  const dim = new Date(y, m + 1, 0).getDate();

  const busy = new Set();
  state.tasks.forEach(t => {
    if(t.status !== 'done' && t.due &&
       t.due.getFullYear() === y && t.due.getMonth() === m) busy.add(t.due.getDate());
  });

  for(let i = 0; i < startDow; i++){
    const el = document.createElement('div');
    el.className = 'day empty'; grid.appendChild(el);
  }
  const today = nowTz();
  for(let day = 1; day <= dim; day++){
    const el = document.createElement('div');
    el.className = 'day';
    el.textContent = day;
    if(day === today.getDate() && m === today.getMonth() && y === today.getFullYear())
      el.classList.add('today');
    if(busy.has(day)) el.classList.add('busy');
    el.addEventListener('click', () => showDay(new Date(y, m, day)));
    grid.appendChild(el);
  }
}

/* ───────────────────────── архив ───────────────────────── */
function renderArchive(){
  const root = $('#archiveList');
  root.innerHTML = '';
  const done = state.tasks.filter(t => t.status === 'done')
    .sort((a, b) => (b.doneAt?.getTime() || 0) - (a.doneAt?.getTime() || 0));
  if(!done.length){
    root.innerHTML = '<p class="empty">Пока ничего не выполнено. Отмечайте задачи кнопкой «Выполнено».</p>';
    return;
  }
  const days = new Map();
  done.forEach(t => {
    const key = t.doneAt ? `${t.doneAt.getDate()}.${String(t.doneAt.getMonth() + 1).padStart(2, '0')}` : '';
    days.set(key, [...(days.get(key) || []), t]);
  });
  days.forEach((tasks, day) => {
    const sec = document.createElement('div');
    sec.className = 'sec';
    sec.innerHTML = `${day}<span class="n">${tasks.length}</span>`;
    root.appendChild(sec);
    plainList(root, tasks);
  });
}

/* ───────────────────────── тост ───────────────────────── */
let toastTimer;
function toast(text, undo){
  const el = $('#toast');
  const btn = $('#toastUndo');
  if(sheet.open) sheet.append(el); // иначе тост скрыт под шторкой
  $('#toastText').textContent = text;
  if(undo){
    btn.hidden = false;
    btn.onclick = () => { undo(); hideToast(); };
  } else {
    btn.hidden = true;
  }
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 4000);
}
function hideToast(){ $('#toast').classList.remove('on'); }

/* ───────────────────────── роутер ───────────────────────── */
const VIEWS = {
  list:     { title:'Задачи',    tab:'list' },
  task:     { title:'Задача',    back:true },
  calendar: { title:'Календарь', tab:'calendar' },
  archive:  { title:'Архив',     tab:'archive' },
  settings: { title:'Настройки', tab:'settings' }
};
let currentView = 'list';

function go(view, opts = {}){
  currentView = view;
  const cfg = VIEWS[view];
  $$('.view').forEach(v => { v.hidden = v.dataset.view !== view; });
  $('#viewTitle').textContent = opts.title || cfg.title;
  $('#viewCount').textContent = opts.count || '';
  $('#backBtn').hidden = !cfg.back;
  $('#tabbar').hidden = !cfg.tab;
  $('#mainbtnWrap').hidden = view !== 'task';
  $('#fabWrap').hidden = view !== 'list';
  $('#fab').classList.remove('off');
  $$('.tab').forEach(t => {
    if(t.dataset.nav === view) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  $('#content').scrollTop = 0;
  if(view === 'list')     renderList();
  if(view === 'calendar') renderCalendar();
  if(view === 'archive')  renderArchive();
  if(view === 'settings') renderSettings().catch(e => toast(e.message));
  if(inTg){
    $('#backBtn').hidden = true;
    $('#mainbtnWrap').hidden = true;
    cfg.back ? tg.BackButton.show() : tg.BackButton.hide();
    view === 'task' ? tg.MainButton.setText('Сохранить').show() : tg.MainButton.hide();
  }
}

/* ───────────────────────── init ───────────────────────── */
$$('.tab').forEach(t => t.addEventListener('click', () => go(t.dataset.nav)));
$('#backBtn').addEventListener('click', () => go('list'));

$$('#themeSeg button').forEach(b =>
  b.addEventListener('click', () => applyTheme(b.dataset.themeOpt)));

$('.cal-prev').addEventListener('click', () => { calOffset--; renderCalendar(); });
$('.cal-next').addEventListener('click', () => { calOffset++; renderCalendar(); });

buildPgrid();
applyTheme(themePref(), false);
go('list');
if(inTg){
  tg.ready(); tg.expand();
  tg.BackButton.onClick(() => go('list'));
  tg.MainButton.onClick(saveForm);
  tg.onEvent('themeChanged', () => applyTheme(themePref(), false));
}

/* ───────────────────────── вход вне Telegram ───────────────────────── */
function showLogin(){
  $('#login').hidden = false;
  if(sheet.open) sheet.close();
  api('auth/bot').then(r => { $('#loginLink').href = r.link; }).catch(() => {});
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  try{
    const { token } = await api('auth/code', 'POST', { code: $('#loginCode').value });
    store.set(TOKEN_KEY, token);
    location.reload();
  }catch(err){ $('#loginText').textContent = err.message; }
});

/* ───────────────────────── установка (PWA) ───────────────────────── */
if(!inTg){
  if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#iosHint').hidden = !!standalone || !/iphone|ipad|ipod/i.test(navigator.userAgent);
  addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    $('#installBtn').hidden = false;
    $('#installBtn').onclick = () => { e.prompt(); $('#installBtn').hidden = true; };
  });
}
const signedIn = inTg || !!store.get(TOKEN_KEY);
if(signedIn) refresh().catch(e => toast(e.message));
else showLogin();

/* изменения из чата: EventSource не умеет заголовки, читаем поток через fetch */
async function listen(){
  try{
    const res = await fetch('api/events', { headers: { authorization: authHeader() } });
    if(res.status === 401){ if(!inTg) showLogin(); return; }
    const reader = res.body.getReader();
    for(;;){
      const { done, value } = await reader.read();
      if(done) break;
      if(!sheet.open && new TextDecoder().decode(value).includes('data:')) await refresh();
    }
  }catch(e){ /* переподключимся */ }
  setTimeout(listen, 3000);
}
if(signedIn) listen();
document.addEventListener('visibilitychange', () => { if(signedIn && !document.hidden && !sheet.open) refresh().catch(() => {}); });
