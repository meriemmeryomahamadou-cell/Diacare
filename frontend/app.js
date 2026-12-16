/* ==========================================================
   DiaCare - app.js  (الخادم + اللغات + التذكيرات)
   الأقسام:
   1. أدوات صغيرة
   2. الأيقونات
   3. الثوابت
   4. الحالة وتحميل الحساب
   5. دوال مساعدة
   6. شاشة الدخول
   7. صفحات التطبيق (8 صفحات)
   8. الأفعال (الأزرار)
   9. الرسم والتنقل
   ========================================================== */
/* ---------- 1. أدوات صغيرة ---------- */
const $ = (selector) => document.querySelector(selector);
// نحمي الصفحة من أي نص فيه رموز HTML (مثلا اسم المستعمل)
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/* ---------- 2. الأيقونات ---------- */
const ICON_PATHS = {
  home:      'M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  scan:      'M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  meals:     'M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 3c-2 2-3 5-3 8h3v10',
  insulin:   'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  reminders: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0',
  reports:   'M5 21V10M12 21V3M19 21v-7',
  assistant: 'M4 5h16v11H9l-5 4z',
  settings:  'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6',
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${ICON_PATHS[name]}"/></svg>`;
}    
/* ---------- 3. الثوابت ---------- */
// صفحات القائمة (الاسم يجي من t('nav_' + المفتاح))
const TABS = ['home', 'scan', 'meals', 'insulin', 'reminders', 'reports', 'assistant', 'settings'];
const CONTEXTS = ['fasting', 'before', 'after', 'bedtime'];
const MEAL_NAMES = ['Breakfast', 'Lunch', 'Dinner', 'Snack'];
const QUESTION_COUNT = 5;
const THEME_KEY = 'diacare-theme';

// التحاليل الدورية: [اسم, تكرار]
const CHECKUPS = [
  ['chk_hba1c', 'freq_3m'], ['chk_kidney', 'freq_year'], ['chk_eye', 'freq_year'],
  ['chk_lipids', 'freq_year'], ['chk_foot', 'freq_year'],
];

// تذكيرات جاهزة للقياس
const PRESETS = {
  day: ['07:00', '12:30', '19:30', '22:00'],
  night: ['03:00'],
};

const LANGS = [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']];


/* ---------- 4. الحالة وتحميل الحساب ---------- */

let state = {
  unit: 'mg',
  low: 70,
  high: 180,
  ramadan: false,
  loggedIn: false,
  email: '',
  name: '',
  readings: [],        // { time, value (mg/dL), context, meal }
  doses: [],           // { time, type, units }
  meals: [],           // { time, meal, carbs }
};

let foods = [];        // dataset الأكل (من الخادم)
let reminders = [];    // التذكيرات (من الخادم)
let pushState = 'off'; // 'insecure' | 'unsupported' | 'denied' | 'off' | 'on'
let remindersLoaded = false;

// متغيرات مؤقتة للواجهة
let currentTab = 'home';
let reportDays = 7;
let authMode = 'login';
let authNotice = '';                // مفتاح رسالة تظهر في صفحة الدخول
let plate = {};
let plateMeal = 'Breakfast';
let foodQuery = '';
let foodCategory = 'all';
let selectedContext = 'before';
let selectedInsulinType = 'Rapid';
let scannedUnit = '';
let scannedImagePath = '';
let scannedEngine = '';
let scannedConfidence = null;
let scannedCandidates = [];
let autoSaveScan = true;
let activeModal = null;
let activeModalImageUrl = '';
let chatMessages = [];
let confirmClear = false;
let toastTimer;

let theme = (() => {
  try { return localStorage.getItem(THEME_KEY) || ''; } catch (e) { return ''; }
})();

function applyTheme() {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function isDarkTheme() {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function toggleTheme() {
  theme = isDarkTheme() ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* ignore */ }
  applyTheme();
  render();
}

// المنطقة الزمنية تاع الجهاز (باش التذكيرات تجي في وقتها)
function browserTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Algiers'; }
  catch (e) { return 'Africa/Algiers'; }
}

// الأخطاء: الخادم يرجع كود، ونحن نترجموه
function errorKey(e) {
  const key = 'e_' + (e && e.message);
  return (I18N[lang][key] || I18N.en[key]) ? key : 'e_generic';
}
const errorText = (e) => t(errorKey(e));

async function refreshData() {
  const data = await api('/api/data');
  state.readings = data.readings;
  state.doses = data.doses;
  state.meals = data.meals;
}

async function loadAccount() {
  const [me, foodList] = await Promise.all([api('/api/me'), api('/api/foods')]);
  await refreshData();
  Object.assign(state, {
    unit: me.unit, low: me.low, high: me.high, ramadan: me.ramadan,
    email: me.email, name: me.name, loggedIn: true,
  });
  foods = foodList;

  // نزامنو اللغة والمنطقة الزمنية مع الخادم (باش الإشعارات تجي بلغتك وبتوقيتك)
  if (me.lang !== lang || me.tz !== browserTimeZone()) updateSettings({});
}

// يتنادى من api.js كي تنتهي الجلسة
function onSessionExpired() {
  authNotice = 'e_session_expired';
  state.loggedIn = false;
  render();
}

// نبدلو الإعدادات في الخادم ثم في الواجهة
async function updateSettings(changes) {
  const next = {
    unit: state.unit, low: state.low, high: state.high, ramadan: state.ramadan,
    lang: lang, tz: browserTimeZone(),
    ...changes,
  };
  try {
    await api('/api/settings', { method: 'PUT', body: next });
    const { unit, low, high, ramadan } = next;
    Object.assign(state, { unit, low, high, ramadan });
    return true;
  } catch (e) {
    showToast(errorText(e));
    return false;
  }
}


/* ---------- 5. دوال مساعدة ---------- */

const unitLabelFor = (unit) => (unit === 'mg' ? 'mg/dL' : 'mmol/L');

const showValue = (mgdl) =>
  state.unit === 'mg' ? Math.round(mgdl) : (mgdl / 18.016).toFixed(1);

const unitLabel = () => unitLabelFor(state.unit);

function formatExactDisplay(value, unit) {
  return unit === 'mmol' ? Number(value).toFixed(1) : String(Math.round(value));
}

function formatReading(r) {
  if (r.display_value != null && r.display_unit === state.unit) {
    return formatExactDisplay(r.display_value, r.display_unit);
  }
  return String(showValue(r.value));
}

function meterReadingNote(r) {
  if (r.display_value != null && r.display_unit && r.display_unit !== state.unit) {
    return t('meter_exact', {
      v: formatExactDisplay(r.display_value, r.display_unit),
      u: unitLabelFor(r.display_unit),
    });
  }
  return '';
}

function statusOf(value) {
  if (value < state.low)  return { key: 'lo', label: t('st_lo'), symbol: '▼' };
  if (value > state.high) return { key: 'hi', label: t('st_hi'), symbol: '▲' };
  return                         { key: 'ok', label: t('st_ok'), symbol: '●' };
}

function readingsInLast(days) {
  return state.readings
    .filter((r) => r.time > Date.now() - days * 86400000)
    .sort((a, b) => a.time - b.time);
}

function todayOnly(list) {
  const today = new Date().toDateString();
  return list.filter((item) => new Date(item.time).toDateString() === today);
}

function timeAgo(time) {
  const minutes = Math.max(0, (Date.now() - time) / 60000);
  if (minutes < 60)   return t('ago_min', { n: Math.round(minutes) });
  if (minutes < 1440) return t('ago_h', { n: Math.round(minutes / 60) });
  return t('ago_d', { n: Math.round(minutes / 1440) });
}

function computeStats(list) {
  if (!list.length) return null;
  const average = list.reduce((sum, r) => sum + r.value, 0) / list.length;
  const count = (test) => list.filter(test).length;
  return {
    average,
    inRangePercent: Math.round(100 * count((r) => statusOf(r.value).key === 'ok') / list.length),
    lows: count((r) => r.value < state.low),
    highs: count((r) => r.value > state.high),
    hba1c: 3.31 + 0.02392 * average,
    total: list.length,
  };
}

function chartSVG(list) {
  if (list.length < 2) return `<p class="mu">${t('rep_none')}</p>`;

  const W = 320, H = 140, pad = 8;
  const toY = (v) => H - pad - (Math.min(300, Math.max(40, v)) - 40) / 260 * (H - 2 * pad);
  const t0 = list[0].time;
  const span = list[list.length - 1].time - t0 || 1;
  const toX = (time) => pad + (time - t0) / span * (W - 2 * pad);

  const points = list.map((r) => toX(r.time) + ',' + toY(r.value)).join(' ');
  const dots = list.map((r) => {
    const dt = new Date(r.time).toLocaleString();
    const label = `${formatReading(r)} ${unitLabel()} · ${t('ctx_' + r.context)} (${dt})`;
    return `<circle cx="${toX(r.time)}" cy="${toY(r.value)}" r="4" fill="var(--${statusOf(r.value).key})"><title>${escapeHtml(label)}</title></circle>`;
  }).join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${t('trend')}">
      <rect x="0" y="${toY(state.high)}" width="${W}" height="${toY(state.low) - toY(state.high)}"
            fill="var(--ok)" opacity=".15"/>
      <polyline fill="none" stroke="var(--pr)" stroke-width="2" points="${points}"/>
      ${dots}
    </svg>`;
}

const statTile = (value, label) =>
  `<div class="t"><b>${value}</b><span>${label}</span></div>`;

const pageHeader = (title, subtitle) => `
  <div class="topbar">
    <div>
      <h2>${title}</h2>
      <p class="mu">${subtitle}</p>
    </div>
    <button type="button" class="ghost theme-btn" onclick="toggleTheme()" aria-label="Theme">
      ${isDarkTheme() ? '☀ ' + t('theme_light') : '☾ ' + t('theme_dark')}
    </button>
  </div>`;

// خيارات القائمة المنسدلة تاع الوجبات
function mealOptions(selected, extra = []) {
  return [...MEAL_NAMES, ...extra]
    .map((name) => `<option value="${name}"${name === selected ? ' selected' : ''}>${t('meal_' + name)}</option>`)
    .join('');
}

// اسم الأكلة بلغة التطبيق
const foodName = (food) => food['name_' + lang] || food.name_en;

function plateCarbs() {
  return Math.round(foods.reduce((sum, food, i) => sum + (plate[i] || 0) * (Number(food.carbs_g) || 0), 0));
}

// أزرار تبديل اللغة
function langSwitcher() {
  return `
    <div class="seg" role="group" aria-label="${t('language')}">
      ${LANGS.map(([code, name]) => `
        <button class="${lang === code ? 'on' : ''}" lang="${code}"
                onclick="setLanguage('${code}')">${name}</button>`).join('')}
    </div>`;
}


/* ---------- 6. شاشة الدخول ---------- */

function loginScreen() {
  const signup = authMode === 'signup';
  const notice = authNotice ? t(authNotice) : '';
  authNotice = '';

  return `
    <div class="auth">

      <section class="hero">
        <div class="logo">${icon('insulin')} DiaCare</div>
        <div>
          <p class="eye">${t('eyebrow')}</p>
          <h1>${t('hero_h1')}</h1>
          <p class="lead">${t('hero_lead')}</p>
        </div>
        <div class="demo">
          <div class="mu">${t('demo_from')}</div>
          <b>142</b> <span class="mu">mg/dL</span>
          <p><span class="b" style="--cx:#6EE0A8">● ${t('st_ok')}</span></p>
          <p class="mu">${t('demo_hint')}</p>
        </div>
      </section>

      <section class="pane">
        ${langSwitcher()}
        <h2>${signup ? t('create_title') : t('welcome')}</h2>

        <div class="tabs" role="tablist">
          <button role="tab" class="${signup ? '' : 'on'}" onclick="setAuthMode('login')">${t('tab_login')}</button>
          <button role="tab" class="${signup ? 'on' : ''}" onclick="setAuthMode('signup')">${t('tab_signup')}</button>
        </div>

        <form onsubmit="handleLogin(event)" novalidate>
          ${signup ? `<label>${t('name')}<input id="fullName" autocomplete="name" maxlength="60"></label>` : ''}

          <label>${t('email')}
            <input id="email" type="email" autocomplete="email" dir="ltr">
          </label>

          <label>${t('password')}
            <div class="pw">
              <input id="password" type="password" dir="ltr"
                     autocomplete="${signup ? 'new-password' : 'current-password'}">
              <button type="button" class="ghost" onclick="togglePassword(this)">${t('show')}</button>
            </div>
          </label>

          <p class="err" id="error" role="alert">${escapeHtml(notice)}</p>
          <button class="btn" id="submitBtn">${signup ? t('btn_signup') : t('btn_login')}</button>
        </form>

        <p class="mu">${t('private_note')}</p>
      </section>
    </div>`;
}

function setAuthMode(mode) {
  authMode = mode;
  render();
}

function togglePassword(button) {
  const input = $('#password');
  const hidden = input.type === 'password';
  input.type = hidden ? 'text' : 'password';
  button.textContent = hidden ? t('hide') : t('show');
}

async function handleLogin(event) {
  event.preventDefault();

  const email = $('#email').value.trim();
  const password = $('#password').value;
  const errorBox = $('#error');

  if (!/\S+@\S+\.\S+/.test(email) || password.length < 6) {
    errorBox.textContent = t('err_invalid');
    return;
  }

  const button = $('#submitBtn');
  button.disabled = true;
  errorBox.textContent = '';
  setToken('');                                  // نمسحو أي توكن قديم قبل الدخول

  try {
    const signup = authMode === 'signup';
    const body = { email, password };
    if (signup) body.name = $('#fullName').value.trim();

    const result = await api(signup ? '/api/auth/signup' : '/api/auth/login',
                             { method: 'POST', body });
    setToken(result.token);
    await loadAccount();
    goTo('home');
  } catch (e) {
    errorBox.textContent = errorText(e);
    button.disabled = false;
  }
}


/* ---------- 7. صفحات التطبيق ---------- */

/* ----- Home ----- */
function homeView() {
  const all = readingsInLast(999);
  const last = all[all.length - 1];
  const weekStats = computeStats(readingsInLast(7));

  const hour = new Date().getHours();
  const name = state.name || (state.email || '').split('@')[0];
  const greeting = hour < 12 ? t('greet_am') : hour < 18 ? t('greet_pm') : t('greet_eve');

  let html = pageHeader(greeting + (name ? ', ' + escapeHtml(name) : ''), t('home_sub'));

  if (state.ramadan) {
    html += `
      <div class="c" style="border-color:var(--pr)">
        <h3>${t('ram_title')}</h3>
        <p class="mu">${t('ram_body', { v: showValue(70), u: unitLabel() })}</p>
      </div>`;
  }
  if (last && last.value < 70) {
    html += `
      <div class="c" style="border-color:var(--lo)">
        <h3>${t('low_title')}</h3>
        <p>${t('low_body')}</p>
      </div>`;
  }
  if (last && last.value > 250) {
    html += `
      <div class="c" style="border-color:var(--hi)">
        <h3>${t('high_title')}</h3>
        <p>${t('high_body', { v: showValue(250), u: unitLabel() })}</p>
      </div>`;
  }

  let left = '';
  if (last) {
    const s = statusOf(last.value);
    const note = meterReadingNote(last);
    left += `
      <div class="c" style="text-align:center">
        <div class="mu">${t('last_reading', { ctx: t('ctx_' + last.context), ago: timeAgo(last.time) })}</div>
        <div class="big" style="color:var(--${s.key})" dir="ltr">${formatReading(last)}</div>
        <div class="mu">${unitLabel()}</div>
        ${note ? `<div class="mu">${escapeHtml(note)}</div>` : ''}
        ${last.notes ? `<div class="mu">${escapeHtml(last.notes)}</div>` : ''}
        <div class="scan-meta">
          <span class="b" style="--cx:var(--${s.key})">${s.symbol} ${s.label}</span>
          ${last.image_path ? `<button type="button" class="icon-btn" onclick="openReadingModal(${last.id})">📷 ${t('view_photo')}</button>` : ''}
          <button type="button" class="icon-btn" onclick="openReadingModal(${last.id})">${t('edit_btn')}</button>
        </div>
      </div>`;
  } else {
    left += `
      <div class="c">
        <h3>${t('no_readings')}</h3>
        <p class="mu">${t('no_readings_hint')}</p>
      </div>`;
  }

  const dayStats = computeStats(todayOnly(state.readings));
  const monthStats = computeStats(readingsInLast(30));
  if (dayStats || weekStats || monthStats) {
    left += `
      <div class="g">
        ${statTile(dayStats ? showValue(dayStats.average) : '—', t('per_daily'))}
        ${statTile(weekStats ? showValue(weekStats.average) : '—', t('per_weekly'))}
        ${statTile(monthStats ? showValue(monthStats.average) : '—', t('per_monthly'))}
      </div>`;
  }
  if (weekStats) {
    left += `
      <div class="g">
        ${statTile(showValue(weekStats.average), t('avg7'))}
        ${statTile(weekStats.inRangePercent + '%', t('tir'))}
        ${statTile(weekStats.hba1c.toFixed(1) + '%', t('hba1c'))}
      </div>
      <div class="c">
        <h3>${t('trend7')}</h3>
        ${chartSVG(readingsInLast(7))}
      </div>`;
  }

  const recentRows = all.slice(-6).reverse().map((r) => {
    const s = statusOf(r.value);
    const note = meterReadingNote(r);
    return `
      <div class="row">
        <span class="mu">${t('ctx_' + r.context)} · ${timeAgo(r.time)}${note ? ' · ' + escapeHtml(note) : ''}</span>
        <span class="mini-actions">
          <b style="color:var(--${s.key})">${s.symbol} ${formatReading(r)}</b>
          ${r.image_path ? `<button type="button" class="icon-btn" onclick="openReadingModal(${r.id})" title="${t('view_photo')}">📷</button>` : ''}
          <button type="button" class="icon-btn" onclick="openReadingModal(${r.id})">${t('edit_btn')}</button>
        </span>
      </div>`;
  }).join('') || `<p class="mu">${t('nothing')}</p>`;

  const right = `
    <div class="c">
      <h3>${t('tip')}</h3>
      <p>${t('tip_' + (new Date().getDate() % 3))}</p>
    </div>
    <div class="c">
      <h3>${t('recent')}</h3>
      ${recentRows}
    </div>`;

  html += `<div class="dg"><div>${left}</div><div>${right}</div></div>`;

  const actions = [
    ['scan', 'qa_scan'], ['meals', 'qa_meals'], ['insulin', 'qa_ins'], ['reports', 'qa_rep'],
  ];
  html += `
    <h3>${t('quick')}</h3>
    <div class="qa">
      ${actions.map(([tab, key]) => `
        <button onclick="goTo('${tab}')">
          ${icon(tab)}
          <span>${t(key)}<br><span class="mu">${t(key + '_sub')}</span></span>
        </button>`).join('')}
    </div>`;

  return html;
}
/* ----- Meals (من dataset الأكل) ----- */
function filteredFoodRows() {
  const q = foodQuery.trim().toLowerCase();
  let lastCategory = '';
  const rows = foods.map((food, i) => {
    if (foodCategory !== 'all' && food.category !== foodCategory) return '';
    if (q) {
      const hay = `${food.name_en} ${food.name_fr} ${food.name_ar} ${food.category}`.toLowerCase();
      if (!hay.includes(q)) return '';
    }
    const heading = food.category !== lastCategory
      ? `<h3 style="margin:14px 0 8px">${escapeHtml(tCategory(food.category))}</h3>` : '';
    lastCategory = food.category;
    const qty = plate[i] || 0;

    return heading + `
      <div class="c row food-item ${qty ? 'food-active' : ''}">
        <div>
          <b>${escapeHtml(foodName(food))}</b>
          <div class="mu">${escapeHtml(tPortion(food.portion))} · ${Number(food.carbs_g) || 0} g</div>
        </div>
        <div class="qty">
          <button onclick="changePlate(${i}, -1)" aria-label="${t('remove_one')}">−</button>
          <b>${qty}</b>
          <button onclick="changePlate(${i}, 1)" aria-label="${t('add_one')}">+</button>
        </div>
      </div>`;
  }).join('');
  if (!foods.length) return `<div class="c mu">${t('foods_fail')}</div>`;
  return rows || `<div class="c mu">${t('food_empty')}</div>`;
}

function setFoodQuery(val) {
  foodQuery = val;
  const list = $('#foodList');
  if (list) list.innerHTML = filteredFoodRows();
}

function setFoodCategory(cat) {
  foodCategory = cat;
  render();
}

function clearPlate() {
  plate = {};
  render();
}

function mealsView() {
  const total = plateCarbs();
  const todayCarbs = todayOnly(state.meals).reduce((sum, m) => sum + m.carbs, 0);
  const categories = ['all', ...new Set(foods.map((f) => f.category).filter(Boolean))];
  const catChips = categories.map((cat) => `
    <button type="button" class="${foodCategory === cat ? 'on' : ''}"
            onclick="setFoodCategory('${escapeHtml(cat)}')">
      ${cat === 'all' ? t('food_all') : escapeHtml(tCategory(cat))}
    </button>`).join('');

  const selectedItems = foods.map((food, i) => {
    const qty = plate[i] || 0;
    if (!qty) return '';
    return `<div class="row"><span>${escapeHtml(foodName(food))} × ${qty}</span><b>${qty * (Number(food.carbs_g) || 0)} g</b></div>`;
  }).join('');

  const platePct = Math.min(100, Math.round((total / 75) * 100));

  const recentMeals = state.meals.slice(-4).reverse().map((m) => `
    <div class="row"><span>${t('meal_' + m.meal)} · ${timeAgo(m.time)}</span><b>${m.carbs} g</b></div>`
  ).join('') || `<p class="mu">${t('no_meals')}</p>`;

  return pageHeader(t('meals_title'), t('meals_sub')) + `
    <div class="g g2">
      ${statTile(todayCarbs + ' g', t('carbs_today'))}
      ${statTile(total + ' g', t('plate_now'))}
    </div>
    <div class="dg">
      <div>
        <div class="c food-filter-bar">
          <input id="foodSearch" type="search" value="${escapeHtml(foodQuery)}"
                 placeholder="${t('food_search')}" oninput="setFoodQuery(this.value)">
          <div class="chips" role="group">${catChips}</div>
        </div>
        <div id="foodList">${filteredFoodRows()}</div>
      </div>
      <div>
        <div class="c">
          <div class="carb-meter" aria-hidden="true">
            <div class="carb-meter-fill" style="width:${platePct}%"></div>
          </div>
          ${selectedItems ? `<div class="plate-summary">${selectedItems}</div>` : ''}
          <label>${t('meal_label')}
            <select onchange="plateMeal = this.value">${mealOptions(plateMeal)}</select>
          </label>
          <div class="btnrow">
            <button class="btn" style="flex:1" onclick="saveMeal()">${t('save_meal', { g: total })}</button>
            ${total ? `<button type="button" class="ghost" onclick="clearPlate()">${t('plate_clear')}</button>` : ''}
          </div>
        </div>
        <div class="c">
          <h3>${t('recent_meals')}</h3>
          ${recentMeals}
        </div>
      </div>
    </div>`;
}

/* ----- Reminders ----- */
function notificationCard() {
  const box = (body, buttons = '') =>
    `<div class="c"><h3>${t('notif_title')}</h3>${body}${buttons}</div>`;

  if (pushState === 'on') {
    return box(
      `<p><span class="b" style="--cx:var(--ok)">● ${t('notif_on')}</span></p>`,
      `<div class="btnrow">
         <button class="ghost" onclick="testPush()">${t('btn_test')}</button>
         <button class="ghost" onclick="turnOffPush()">${t('btn_disable')}</button>
       </div>`);
  }
  if (pushState === 'off') {
    return box(`<p class="mu">${t('notif_off')}</p>`,
               `<button class="btn" onclick="turnOnPush()">${t('btn_enable')}</button>`);
  }
  return box(`<p class="mu">${t('notif_' + pushState)}</p>`);   // denied / insecure / unsupported
}

/* ----- Reports ----- */
function reportsView() {
  const list = reportDays === 1 ? todayOnly(state.readings).sort((a, b) => a.time - b.time) : readingsInLast(reportDays);
  const stats = computeStats(list);

  const periods = [[1, 'per_daily'], [7, 'per_weekly'], [30, 'per_monthly']];
  const periodButtons = periods.map(([days, key]) =>
    `<button class="${reportDays === days ? 'on' : ''}" onclick="setReportDays(${days})">${t(key)}</button>`
  ).join('');

  const header = pageHeader(t('rep_title'), t('rep_sub')) +
    `<div class="seg">${periodButtons}</div>`;

  if (!stats) return header + `<div class="c">${t('rep_none')}</div>`;

  const values = list.map((r) => r.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const variance = values.reduce((acc, v) => acc + (v - stats.average) ** 2, 0) / values.length;
  const cvPct = stats.average > 0 ? Math.round((Math.sqrt(variance) / stats.average) * 1000) / 10 : 0;

  const lowPct  = Math.round(100 * stats.lows / stats.total);
  const highPct = Math.round(100 * stats.highs / stats.total);
  const okPct   = Math.max(0, 100 - lowPct - highPct);

  const ctxRows = CONTEXTS.map((ctx) => {
    const cList = list.filter((r) => r.context === ctx);
    if (!cList.length) return '';
    const cAvg = cList.reduce((s, r) => s + r.value, 0) / cList.length;
    const pct = Math.min(100, Math.round((cAvg / 300) * 100));
    return `
      <div style="margin-bottom:10px">
        <div class="row"><span>${t('ctx_' + ctx)} (${cList.length})</span><b>${showValue(cAvg)} ${unitLabel()}</b></div>
        <div class="ctx-bar"><i style="width:${pct}%"></i></div>
      </div>`;
  }).join('');

  const cutoff = reportDays === 1 ? new Date().setHours(0, 0, 0, 0) : Date.now() - reportDays * 86400000;
  const periodDoses = state.doses.filter((d) => d.time >= cutoff);
  const rapidSum = Math.round(periodDoses.filter((d) => d.type === 'Rapid').reduce((s, d) => s + d.units, 0) * 10) / 10;
  const basalSum = Math.round(periodDoses.filter((d) => d.type === 'Basal').reduce((s, d) => s + d.units, 0) * 10) / 10;
  const carbsSum = state.meals.filter((m) => m.time >= cutoff).reduce((s, m) => s + m.carbs, 0);

  const dailyBuckets = {};
  list.forEach((r) => {
    const key = new Date(r.time).toLocaleDateString(lang === 'ar' ? 'ar-DZ' : lang, { month: 'short', day: 'numeric' });
    (dailyBuckets[key] = dailyBuckets[key] || []).push(r.value);
  });
  const dailyRows = Object.entries(dailyBuckets).reverse().slice(0, 10).map(([day, arr]) => {
    const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
    return `<div class="row"><span>${escapeHtml(day)} · ${t('rep_readings_count', { n: arr.length })}</span><b>${showValue(avg)} ${unitLabel()}</b></div>`;
  }).join('');

  const checkups = CHECKUPS.map(([name, freq]) =>
    `<div class="row"><span>${t(name)}</span><span class="mu">${t(freq)}</span></div>`
  ).join('');

  return header + `
    <div class="g g4">
      ${statTile(showValue(stats.average) + ' ' + unitLabel(), t('average'))}
      ${statTile(stats.hba1c.toFixed(1) + '%', t('hba1c'))}
      ${statTile(showValue(minVal) + '–' + showValue(maxVal), t('rep_minmax'))}
      ${statTile(cvPct + '%', t('rep_cv'))}
    </div>
    <div class="dg">
      <div>
        <div class="c">
          <h3>${t('trend')} · ${t('rep_readings_count', { n: stats.total })}</h3>
          ${chartSVG(list)}
        </div>
        <div class="c">
          <h3>${t('rep_by_ctx')}</h3>
          ${ctxRows || `<p class="mu">${t('nothing')}</p>`}
        </div>
        <div class="c">
          <h3>${t('rep_daily_log')}</h3>
          ${dailyRows}
        </div>
      </div>
      <div>
        <div class="c">
          <h3>${t('tir_title', { p: okPct })}</h3>
          <div class="bar" role="img" aria-label="${t('rep_aria', { lo: lowPct, ok: okPct, hi: highPct })}">
            <i style="width:${lowPct}%;background:var(--lo)"></i>
            <i style="width:${okPct}%;background:var(--ok)"></i>
            <i style="width:${highPct}%;background:var(--hi)"></i>
          </div>
          <div class="mu">▼ ${t('st_lo')} ${lowPct}% · ● ${t('st_ok')} ${okPct}% · ▲ ${t('st_hi')} ${highPct}%</div>
        </div>
        <div class="c">
          <h3>${t('rep_insulin_carbs')}</h3>
          <div class="row"><span>${t('ins_Rapid')}</span><b>${rapidSum} u</b></div>
          <div class="row"><span>${t('ins_Basal')}</span><b>${basalSum} u</b></div>
          <div class="row"><span>${t('rep_carbs_total')}</span><b>${carbsSum} g</b></div>
        </div>
        <div class="c">
          <h3>${t('routine')}</h3>
          ${checkups}
        </div>
      </div>
    </div>
    <div class="btnrow">
      <button class="btn" style="flex:1" onclick="downloadCsvReport(${reportDays})">${t('download')}</button>
      <button class="ghost" onclick="window.print()">${t('print_report')}</button>
    </div>`;
}

/* ----- Assistant ----- */
function assistantView() {
  const messages = chatMessages.map((m) =>
    `<div class="msg ${m.from}">${m.text}</div>`
  ).join('') || `<p class="mu">${t('asst_pick')}</p>`;

  const questionButtons = Array.from({ length: QUESTION_COUNT }, (_, i) =>
    `<button onclick="ask(${i})">${t('q_' + i)}</button>`
  ).join('');

  return pageHeader(t('asst_title'), t('asst_sub')) + `
    <div class="c">${messages}</div>
    <div class="chips">${questionButtons}</div>`;
}

/* ----- Settings ----- */
function settingsView() {
  const unitButtons = [['mg', 'mg/dL'], ['mmol', 'mmol/L']].map(([unit, label]) =>
    `<button class="${state.unit === unit ? 'on' : ''}" onclick="setUnit('${unit}')">${label}</button>`
  ).join('');

  return pageHeader(t('set_title'), t('set_sub')) + `
    <div class="c">
      <b>${t('language')}</b>
      ${langSwitcher()}

      <b>${t('glucose_unit')}</b>
      <div class="seg">${unitButtons}</div>

      <b>${t('range_title')}</b>
      <div class="g g2" style="margin-top:8px">
        <label>${t('lowest')}<input id="rangeLow" type="number" value="${state.low}" dir="ltr"></label>
        <label>${t('highest')}<input id="rangeHigh" type="number" value="${state.high}" dir="ltr"></label>
      </div>
      <button class="ghost" onclick="saveRange()">${t('save_range')}</button>
    </div>

    <div class="c row">
      <label for="ramadan" style="margin:0">${t('ramadan')}
        <div class="mu">${t('ramadan_sub')}</div>
      </label>
      <input id="ramadan" type="checkbox" role="switch" class="switch"
             ${state.ramadan ? 'checked' : ''} onchange="toggleRamadan(this.checked)">
    </div>

    <div class="c btnrow">
      <button class="ghost" onclick="loadDemoData()">${t('demo_data')}</button>
      <button class="ghost" onclick="clearAll(this)">${t('clear_data')}</button>
      <button class="ghost" onclick="logout()">${t('logout')}</button>
    </div>

    <p class="mu">${t('signed_in', { email: escapeHtml(state.email) })} ${t('tracking_only')}</p>`;
}

const VIEWS = {
  home: homeView,
  scan: scanView,
  meals: mealsView,
  insulin: insulinView,
  reminders: remindersView,
  reports: reportsView,
  assistant: assistantView,
  settings: settingsView,
};

/* ---------- 8. الأفعال (الأزرار) ---------- */
/* ----- اللغة ----- */
function setLanguage(newLang) {
  lang = newLang;
  try { localStorage.setItem(LANG_KEY, lang); } catch (e) { /* نتجاهلو */ }
  applyLang();
  chatMessages = [];                              // الرسائل القديمة بلغة قديمة
  if (state.loggedIn) updateSettings({});         // الخادم يعرف لغتك (للإشعارات)
  render();
}

/* ----- Scan ----- */
function chooseContext(key, button) {
  selectedContext = key;
  document.querySelectorAll('#contextChips button')
    .forEach((b) => b.classList.toggle('on', b === button));
}

function applyScanUnit(unit) {
  scannedUnit = unit;
  document.querySelectorAll('#scanUnitChips button')
    .forEach((b) => b.classList.toggle('on', b.dataset.unit === unit));
  const lbl = $('#scanUnitLabel');
  if (lbl) lbl.textContent = t('scan_detected', { u: unitLabelFor(unit) });
}

function chooseScanUnit(unit) {
  applyScanUnit(unit);
}

function toggleAutoSaveScan(checked) {
  autoSaveScan = checked;
}

// قراءة الرقم الظاهر في صورة جهاز القياس
async function readPhoto(input) {
  const file = input.files[0];
  if (file) await scanFile(file);
}

function handlePhotoDrop(event) {
  event.preventDefault();
  event.currentTarget.classList.remove('dragover');
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) scanFile(file);
}

async function scanSampleMeter() {
  try {
    const resp = await fetch('img/meter.jpg');
    const blob = await resp.blob();
    const file = new File([blob], 'sample-meter.jpg', { type: blob.type || 'image/jpeg' });
    await scanFile(file);
  } catch (e) {
    showToast(errorText(e));
  }
}

function pickCandidate(index) {
  const cand = scannedCandidates[index];
  if (!cand) return;
  const unit = cand.display_unit || state.unit;
  const exact = formatExactDisplay(cand.display_value, unit);
  applyScanUnit(unit);
  if ($('#glucoseValue')) $('#glucoseValue').value = exact;
  document.querySelectorAll('#candChips button')
    .forEach((b, i) => b.classList.toggle('on', i === index));
  const tag = $('#tag');
  if (tag) tag.textContent = t('scan_detected_ok', { v: exact, u: unitLabelFor(unit) });
}

async function scanFile(file) {
  const preview = $('#pv');
  const tag = $('#tag');
  const meta = $('#scanMeta');
  preview.src = URL.createObjectURL(file);
  preview.hidden = false;
  tag.hidden = false;
  tag.textContent = t('scan_reading');
  if (meta) meta.innerHTML = '';

  scannedImagePath = '';
  scannedEngine = '';
  scannedConfidence = null;
  scannedCandidates = [];

  const form = new FormData();
  form.append('file', file);
  form.append('context', selectedContext);
  form.append('meal', ($('#scanMeal') && $('#scanMeal').value) || '');
  form.append('notes', ($('#scanNotes') && $('#scanNotes').value) || '');
  form.append('auto_save', autoSaveScan ? 'true' : 'false');

  try {
    const res = await api('/api/readings/scan', { method: 'POST', body: form });
    const unit = res.display_unit || state.unit;
    const exact = formatExactDisplay(res.display_value, unit);
    applyScanUnit(unit);
    if ($('#glucoseValue')) $('#glucoseValue').value = exact;

    scannedEngine = res.ocr_engine || 'rapidocr';
    scannedConfidence = res.confidence ?? null;
    scannedCandidates = res.candidates || [];

    if (meta) {
      const confBadge = scannedConfidence != null
        ? `<span class="pill">${t('scan_conf', { p: Math.round(scannedConfidence * 100) })}</span>` : '';
      const engBadge = `<span class="pill">${escapeHtml(scannedEngine.toUpperCase())}</span>`;
      let candHtml = '';
      if (!res.saved && scannedCandidates.length > 1) {
        candHtml = `<div class="mu" style="width:100%;margin-top:6px">${t('scan_candidates')}</div>
          <div class="cand-chips" id="candChips">
            ${scannedCandidates.map((c, i) =>
              `<button type="button" class="${i === 0 ? 'on' : ''}" onclick="pickCandidate(${i})">
                 ${escapeHtml(formatExactDisplay(c.display_value, c.display_unit))} ${unitLabelFor(c.display_unit)}
               </button>`
            ).join('')}
          </div>`;
      }
      meta.innerHTML = `${engBadge}${confBadge}${candHtml}`;
    }

    if (res.saved && res.reading) {
      state.readings.push(res.reading);
      scannedImagePath = '';
      scannedUnit = '';
      scannedEngine = '';
      scannedConfidence = null;
      tag.textContent = t('scan_saved_auto', { v: exact, u: unitLabelFor(unit) });
      showToast(res.reading.recheck ? t('toast_recheck') : t('toast_reading'));
      goTo('home');
    } else {
      scannedImagePath = res.image_path || '';
      tag.textContent = t('scan_detected_ok', { v: exact, u: unitLabelFor(unit) });
    }
  } catch (e) {
    const msg = errorText(e);
    tag.textContent = msg;
    showToast(msg);
  }
}

async function saveReading() {
  const unit = scannedUnit || state.unit;
  const typed = parseFloat($('#glucoseValue').value);
  const mgdl = unit === 'mg' ? typed : typed * 18.016;

  if (!typed || mgdl < 20 || mgdl > 600) {
    showToast(t('toast_valid_glucose'));
    return;
  }

  try {
    const saved = await api('/api/readings', {
      method: 'POST',
      body: {
        value: Math.round(mgdl),
        display_value: typed,
        display_unit: unit,
        image_path: scannedImagePath,
        context: selectedContext,
        meal: $('#scanMeal').value,
        notes: ($('#scanNotes') && $('#scanNotes').value) || '',
        ocr_engine: scannedEngine,
        ocr_confidence: scannedConfidence,
      },
    });
    state.readings.push(saved);
    scannedImagePath = '';
    scannedUnit = '';
    scannedEngine = '';
    scannedConfidence = null;
    scannedCandidates = [];
    showToast(saved.recheck ? t('toast_recheck') : t('toast_reading'));
    goTo('home');
  } catch (e) {
    showToast(errorText(e));
  }
}

/* ----- Reading Detail / Photo / Edit Modal ----- */
function closeModal() {
  activeModal = null;
  if (activeModalImageUrl) {
    URL.revokeObjectURL(activeModalImageUrl);
    activeModalImageUrl = '';
  }
  render();
}

async function openReadingModal(id) {
  const reading = state.readings.find((r) => r.id === id);
  if (!reading) return;
  activeModal = reading;
  if (activeModalImageUrl) {
    URL.revokeObjectURL(activeModalImageUrl);
    activeModalImageUrl = '';
  }
  render();

  if (reading.image_path) {
    try {
      const resp = await fetch(`${API_URL}/api/readings/${id}/image`, {
        headers: { Authorization: 'Bearer ' + getToken() },
      });
      if (resp.ok) {
        const blob = await resp.blob();
        activeModalImageUrl = URL.createObjectURL(blob);
        const img = $('#modalPhoto');
        if (img) {
          img.src = activeModalImageUrl;
          img.hidden = false;
        }
      }
    } catch (e) { /* ignore preview error */ }
  }
}

async function saveReadingEdit(id) {
  const unit = $('#editUnit').value;
  const typed = parseFloat($('#editVal').value);
  const mgdl = unit === 'mg' ? typed : typed * 18.016;
  if (!typed || mgdl < 20 || mgdl > 600) {
    showToast(t('toast_valid_glucose'));
    return;
  }
  try {
    const updated = await api(`/api/readings/${id}`, {
      method: 'PUT',
      body: {
        value: Math.round(mgdl),
        display_value: typed,
        display_unit: unit,
        context: $('#editCtx').value,
        meal: $('#editMeal').value,
        notes: $('#editNotes').value,
      },
    });
    const idx = state.readings.findIndex((r) => r.id === id);
    if (idx >= 0) state.readings[idx] = updated;
    showToast(t('reading_updated'));
    closeModal();
  } catch (e) {
    showToast(errorText(e));
  }
}

async function deleteReadingById(id) {
  try {
    await api(`/api/readings/${id}`, { method: 'DELETE' });
    state.readings = state.readings.filter((r) => r.id !== id);
    showToast(t('reading_deleted'));
    closeModal();
  } catch (e) {
    showToast(errorText(e));
  }
}

function readingModalHtml() {
  if (!activeModal) return '';
  const r = activeModal;
  const unit = r.display_unit || state.unit;
  const val = r.display_value != null ? formatExactDisplay(r.display_value, unit) : showValue(r.value);
  const ctxOpts = CONTEXTS.map((k) => `<option value="${k}"${r.context === k ? ' selected' : ''}>${t('ctx_' + k)}</option>`).join('');
  const unitOpts = ['mg', 'mmol'].map((u) => `<option value="${u}"${unit === u ? ' selected' : ''}>${unitLabelFor(u)}</option>`).join('');

  return `
    <div class="modal-bg" onclick="if(event.target===this)closeModal()">
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="row" style="margin-bottom:8px">
          <h3>${t('edit_btn')}</h3>
          <button type="button" class="icon-btn" onclick="closeModal()">${t('close_btn')}</button>
        </div>
        ${r.image_path ? `<img id="modalPhoto" alt="${t('scan_photo_alt')}" ${activeModalImageUrl ? `src="${activeModalImageUrl}"` : 'hidden'}>` : ''}
        <div class="g g2">
          <label>${t('scan_detected', { u: unitLabelFor(unit) })}
            <input id="editVal" type="number" step="any" value="${escapeHtml(val)}" dir="ltr">
          </label>
          <label>${t('scan_unit')}
            <select id="editUnit">${unitOpts}</select>
          </label>
        </div>
        <div class="g g2">
          <label>${t('scan_when')}<select id="editCtx">${ctxOpts}</select></label>
          <label>${t('scan_meal')}<select id="editMeal">${mealOptions(r.meal || 'none', ['none'])}</select></label>
        </div>
        <label>${t('scan_notes')}
          <input id="editNotes" value="${escapeHtml(r.notes || '')}" maxlength="200">
        </label>
        <div class="btnrow">
          <button class="btn" style="flex:1" onclick="saveReadingEdit(${r.id})">${t('save_changes')}</button>
          <button type="button" class="ghost" style="color:var(--lo);border-color:var(--lo)" onclick="deleteReadingById(${r.id})">${t('delete')}</button>
        </div>
      </div>
    </div>`;
}

async function downloadCsvReport(days) {
  try {
    const resp = await fetch(`${API_URL}/api/export.csv?days=${days}`, {
      headers: { Authorization: 'Bearer ' + getToken() },
    });
    if (!resp.ok) throw new Error('generic');
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diacare-${days}d-report.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(t('pdf_toast'));
  } catch (e) {
    showToast(errorText(e));
  }
}

/* ----- Meals ----- */
function changePlate(index, delta) {
  plate[index] = Math.max(0, (plate[index] || 0) + delta);
  render();
}

async function saveMeal() {
  const carbs = plateCarbs();
  if (!carbs) {
    showToast(t('toast_dish'));
    return;
  }
  if (carbs > 1000) {
    showToast(t('plate_max_carbs'));
    return;
  }
  try {
    const saved = await api('/api/meals', { method: 'POST', body: { meal: plateMeal, carbs } });
    state.meals.push(saved);
    plate = {};
    showToast(t('toast_meal'));
    render();
  } catch (e) {
    showToast(errorText(e));
  }
}

async function saveDose() {
  const units = parseFloat($('#units').value);
  if (!units || units <= 0 || units > 100) {
    showToast(t('toast_units'));
    return;
  }
  try {
    const saved = await api('/api/doses', {
      method: 'POST',
      body: { type: selectedInsulinType, units },
    });
    state.doses.push(saved);
    showToast(t('toast_dose'));
    render();
  } catch (e) {
    showToast(errorText(e));
  }
}

/* ----- Reminders ----- */
async function loadReminders() {
  try {
    reminders = await api('/api/reminders');
  } catch (e) {
    showToast(errorText(e));
  }
  pushState = await getPushState();
  remindersLoaded = true;
  if (currentTab === 'reminders') render();
}

async function turnOnPush() {
  try {
    pushState = await enablePush();
    if (pushState === 'on') showToast(t('toast_notif_on'));
  } catch (e) {
    showToast(errorText(e));
  }
  render();
}

async function turnOffPush() {
  await disablePush();
  pushState = await getPushState();
  showToast(t('toast_notif_off'));
  render();
}

async function testPush() {
  try {
    await api('/api/push/test', { method: 'POST' });
    showToast(t('toast_test'));
  } catch (e) {
    showToast(errorText(e));
  }
}

async function addReminder() {
  const kind = $('#remKind').value;
  const time = $('#remTime').value;
  if (!/^\d\d:\d\d$/.test(time)) {
    showToast(t('e_bad_values'));
    return;
  }
  try {
    await api('/api/reminders', { method: 'POST', body: { kind, time } });
    reminders = await api('/api/reminders');
    showToast(t('toast_rem_added'));
    render();
  } catch (e) {
    showToast(errorText(e));
  }
}

// يزيد مجموعة تذكيرات قياس السكر (يتجاهل اللي موجودين)
async function addPresets(setName) {
  let added = 0;
  try {
    for (const time of PRESETS[setName]) {
      if (reminders.some((r) => r.kind === 'glucose' && r.time === time)) continue;
      await api('/api/reminders', { method: 'POST', body: { kind: 'glucose', time } });
      added++;
    }
    reminders = await api('/api/reminders');
    if (added) showToast(t('toast_presets', { n: added }));
  } catch (e) {
    showToast(errorText(e));
  }
  render();
}

async function toggleReminder(id, enabled) {
  try {
    await api('/api/reminders/' + id, { method: 'PUT', body: { enabled } });
    const item = reminders.find((r) => r.id === id);
    if (item) item.enabled = enabled;
  } catch (e) {
    showToast(errorText(e));
    render();                                     // نرجعو الزر كيما كان
  }
}

async function deleteReminder(id) {
  try {
    await api('/api/reminders/' + id, { method: 'DELETE' });
    reminders = reminders.filter((r) => r.id !== id);
    render();
  } catch (e) {
    showToast(errorText(e));
  }
}

/* ----- Reports ----- */
function setReportDays(days) {
  reportDays = days;
  render();
}

/* ----- Assistant ----- */
function ask(index) {
  chatMessages.push({ from: 'me',  text: t('q_' + index) });
  chatMessages.push({ from: 'bot', text: answerFor(index) });
  render();
}

function answerFor(index) {
  if (index === 1 || index === 2) return t('a_' + index);

  if (index === 3) {
    const today = computeStats(todayOnly(state.readings));
    const month = computeStats(readingsInLast(30));
    if (!today) return t('a_3_none');
    return t('a_3_today', {
      cnt: today.total,
      avg: showValue(today.average),
      u: unitLabel(),
      m_cnt: month ? month.total : today.total,
      m_avg: showValue(month ? month.average : today.average),
      m_tir: month ? month.inRangePercent : today.inRangePercent,
    });
  }

  if (index === 4) {
    const weekAgo = Date.now() - 7 * 86400000;
    const doses = state.doses.filter((d) => d.time > weekAgo);
    const rapid = Math.round(doses.filter((d) => d.type === 'Rapid').reduce((s, d) => s + d.units, 0) * 10) / 10;
    const basal = Math.round(doses.filter((d) => d.type === 'Basal').reduce((s, d) => s + d.units, 0) * 10) / 10;
    const carbs = state.meals.filter((m) => m.time > weekAgo).reduce((s, m) => s + m.carbs, 0);
    return t('a_4', { rapid, basal, carbs });
  }

  const stats = computeStats(readingsInLast(7));
  if (!stats) return t('a_0_none');

  // نلقاو الوقت اللي فيه أعلى متوسط
  const averages = CONTEXTS.map((key) => {
    const list = readingsInLast(7).filter((r) => r.context === key);
    const avg = list.length ? list.reduce((sum, r) => sum + r.value, 0) / list.length : 0;
    return [key, avg];
  }).sort((a, b) => b[1] - a[1]);
  const [peakKey, peakAvg] = averages[0];

  return t('a_0', {
    avg: showValue(stats.average), u: unitLabel(), tir: stats.inRangePercent,
    lo: stats.lows, hi: stats.highs,
    ctx: t('ctx_' + peakKey).toLocaleLowerCase(lang), peak: showValue(peakAvg),
  });
}

/* ----- Settings ----- */
async function setUnit(unit) {
  if (await updateSettings({ unit })) render();
}

async function saveRange() {
  const low = +$('#rangeLow').value;
  const high = +$('#rangeHigh').value;
  if (low < 40 || high > 300 || low >= high) {
    showToast(t('toast_range_bad'));
    return;
  }
  if (await updateSettings({ low, high })) showToast(t('toast_range'));
}

async function toggleRamadan(checked) {
  if (!(await updateSettings({ ramadan: checked }))) render();
}

// بيانات 30 يوم مجربة من الخادم (قياسات + أنسولين + وجبات)
async function loadDemoData() {
  try {
    await api('/api/demo', { method: 'POST' });
    await refreshData();
    showToast(t('toast_demo'));
    render();
  } catch (e) {
    showToast(errorText(e));
  }
}

// المسح يحتاج ضغطتين للتأكيد
async function clearAll(button) {
  if (!confirmClear) {
    confirmClear = true;
    button.textContent = t('clear_confirm');
    return;
  }
  confirmClear = false;
  try {
    await api('/api/data', { method: 'DELETE' });
    state.readings = [];
    state.doses = [];
    state.meals = [];
    showToast(t('toast_cleared'));
    render();
  } catch (e) {
    showToast(errorText(e));
  }
}

function logout() {
  setToken('');
  state.loggedIn = false;
  state.readings = [];
  state.doses = [];
  state.meals = [];
  reminders = [];
  remindersLoaded = false;
  scannedUnit = '';
  scannedImagePath = '';
  scannedEngine = '';
  scannedConfidence = null;
  scannedCandidates = [];
  activeModal = null;
  chatMessages = [];
  render();
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}


/* ---------- 9. الرسم والتنقل ---------- */

function render() {
  confirmClear = false;

  if (!state.loggedIn) {
    $('#root').innerHTML = loginScreen();
    return;
  }

  const navButtons = TABS.map((key) => `
    <button class="${currentTab === key ? 'on' : ''}" onclick="goTo('${key}')"
            ${currentTab === key ? 'aria-current="page"' : ''}>
      ${icon(key)}<span>${t('nav_' + key)}</span>
    </button>`).join('');

  $('#root').innerHTML = `
    <div class="shell">
      <nav class="side" aria-label="${t('nav_main')}">
        <div class="logo">${icon('insulin')} DiaCare</div>
        ${navButtons}
      </nav>
      <main>${VIEWS[currentTab]()}</main>
    </div>${readingModalHtml()}`;

  // في التلفون القائمة تتحرك: نخليو الصفحة الحالية ظاهرة
  const active = document.querySelector('.side .on');
  if (active && active.scrollIntoView) active.scrollIntoView({ inline: 'center', block: 'nearest' });
}

function goTo(tab) {
  currentTab = tab;
  if (tab === 'reminders') {                      // كل مرة ندخلو، نجيبو آخر حالة
    remindersLoaded = false;
    loadReminders();
  }
  window.scrollTo(0, 0);
  render();
}

// تشغيل التطبيق
async function init() {
  applyTheme();
  applyLang();
  // الإشعار يفتح التطبيق في صفحة معينة (#insulin أو #scan)
  const hashTab = location.hash.slice(1);
  if (VIEWS[hashTab]) currentTab = hashTab;
  registerServiceWorker();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const tab = event.data && event.data.go;
      if (state.loggedIn && VIEWS[tab]) goTo(tab);
    });
  }
  if (getToken()) {
    $('#root').innerHTML = `<p class="mu" style="padding:24px">${t('loading')}</p>`;
    try {
      await loadAccount();
    } catch (e) {
      authNotice = errorKey(e);                   // مثلا الخادم مطفي، أو الجلسة انتهت
    }
  }
  render();
  if (state.loggedIn && currentTab === 'reminders') loadReminders();
}
init();
/* ---------- 5b. صور الأجهزة والأنسولين ---------- */

// رسومات SVG جاهزة. إذا حطيتي صورة حقيقية في frontend/img/
// (meter.jpg أو rapid.jpg أو basal.jpg) تظهر مكان الرسمة.
const PHOTO_EXTS = ['jpg', 'png', 'webp'];
const missingPhotos = new Set();          // صور جربناها وما لقيناهاش

// قلم الأنسولين (R = سريع، B = قاعدي)
const penSVG = (letter) => `
  <svg viewBox="0 0 96 96" aria-hidden="true">
    <rect x="47.2" y="3" width="1.6" height="10" rx=".8" fill="var(--mu)"/>
    <rect x="44" y="12" width="8" height="6" rx="1.5" fill="var(--mu)" opacity=".7"/>
    <path d="M39 20h18l2 12H37z" fill="var(--pen)"/>
    <rect x="35" y="30" width="26" height="40" rx="4" fill="var(--sf)" stroke="var(--mu)" stroke-width="1.6"/>
    <rect x="42" y="36" width="12" height="26" rx="2" fill="var(--pen)"/>
    <text x="48" y="54" text-anchor="middle" font-size="13" font-weight="700"
          fill="var(--sf)" font-family="DM Sans, system-ui, sans-serif">${letter}</text>
    <rect x="33" y="70" width="30" height="12" rx="3" fill="var(--pen)"/>
    <path d="M39 72v8M45 72v8M51 72v8M57 72v8" stroke="var(--sf)" stroke-width="1.2" opacity=".6"/>
    <rect x="42" y="82" width="12" height="9" rx="2.5" fill="var(--pen)" opacity=".8"/>
  </svg>`;

// جهاز قياس السكر
const meterSVG = `
  <svg viewBox="0 0 96 96" aria-hidden="true">
    <rect x="41" y="4" width="14" height="20" rx="2" fill="var(--mu)" opacity=".55"/>
    <rect x="22" y="18" width="52" height="74" rx="13" fill="var(--pr)"/>
    <rect x="29" y="27" width="38" height="26" rx="6" fill="var(--sf)"/>
    <text x="48" y="44" text-anchor="middle" font-size="16" font-weight="700"
          fill="var(--tx)" font-family="DM Sans, system-ui, sans-serif">142</text>
    <text x="48" y="50.5" text-anchor="middle" font-size="5.5"
          fill="var(--mu)" font-family="DM Sans, system-ui, sans-serif">mg/dL</text>
    <circle cx="48" cy="71" r="8" fill="var(--sf)" opacity=".9"/>
    <circle cx="34" cy="80" r="3.2" fill="var(--sf)" opacity=".9"/>
    <circle cx="62" cy="80" r="3.2" fill="var(--sf)" opacity=".9"/>
  </svg>`;

const ART = { rapid: penSVG('R'), basal: penSVG('B'), meter: meterSVG };

// artHtml('rapid')  أو  artHtml('meter', 'lg')   (الأحجام: sm / lg)
function artHtml(name, size = '') {
  const photo = missingPhotos.has(name) ? ''
    : `<img class="art-photo" src="img/${name}.${PHOTO_EXTS[0]}" data-name="${name}" data-i="0"
            alt="" onerror="nextPhoto(this)">`;
  return `<span class="art art-${name} ${size ? 'art-' + size : ''}" aria-hidden="true">${ART[name]}${photo}</span>`;
}

// الصورة ما لقيناهاش بـjpg؟ نجربو png ثم webp، وإذا مكاش نخلو الرسمة
function nextPhoto(img) {
  const next = Number(img.dataset.i) + 1;
  if (next < PHOTO_EXTS.length) {
    img.dataset.i = next;
    img.src = `img/${img.dataset.name}.${PHOTO_EXTS[next]}`;
  } else {
    missingPhotos.add(img.dataset.name);
    img.remove();
  }
}


/*
 * From Uiverse.io by 00Kubi - https://uiverse.io/00Kubi/cowardly-eagle-56
 * MIT License, Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi)
 * Adapted for DiaCare blood glucose monitor display.
 */
function meterCyberCardHtml() {
  const trackers = Array.from({ length: 25 }, (_, i) =>
    `<div class="meter-tracker meter-tr-${i + 1}"></div>`
  ).join('');
  const last = state.readings[state.readings.length - 1];
  const badgeText = last ? `${showValue(last.value)} ${unitLabel()}` : 'mg/dL · mmol/L';

  return `
    <div class="meter-cyber-container meter-noselect" onclick="document.getElementById('photo')?.click()" role="button" tabindex="0"
         onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();document.getElementById('photo')?.click()}"
         aria-label="${t('scan_photo')}">
      <div class="meter-cyber-canvas">
        ${trackers}
        <div class="meter-cyber-card">
          <div class="meter-cyber-content">
            <div class="meter-cyber-photo-wrap">
              ${artHtml('meter', 'lg')}
            </div>
            <div class="meter-glare"></div>
            <div class="meter-cyber-lines">
              <span></span><span></span><span></span><span></span>
            </div>
            <p class="meter-cyber-prompt">${t('meter_prompt')}</p>
            <div class="meter-cyber-title">${t('meter_title')}</div>
            <div class="meter-glowing-elements">
              <div class="meter-glow-1"></div>
              <div class="meter-glow-2"></div>
              <div class="meter-glow-3"></div>
            </div>
            <div class="meter-cyber-subtitle">
              <span>${t('meter_sub')}</span>
              <span class="meter-cyber-highlight">${escapeHtml(badgeText)}</span>
            </div>
            <div class="meter-particles">
              <span></span><span></span><span></span><span></span><span></span><span></span>
            </div>
            <div class="meter-corner-elements">
              <span></span><span></span><span></span><span></span>
            </div>
            <div class="meter-scan-line"></div>
          </div>
        </div>
      </div>
    </div>`;
}

/* ----- Scan ----- */
function scanView() {
  const activeUnit = scannedUnit || state.unit;
  const contextButtons = CONTEXTS.map((key) =>
    `<button class="${selectedContext === key ? 'on' : ''}"
             onclick="chooseContext('${key}', this)">${t('ctx_' + key)}</button>`
  ).join('');
  const unitButtons = ['mg', 'mmol'].map((u) =>
    `<button type="button" data-unit="${u}" class="${activeUnit === u ? 'on' : ''}"
             onclick="chooseScanUnit('${u}')">${unitLabelFor(u)}</button>`
  ).join('');

  return pageHeader(t('scan_title'), t('scan_sub')) + `
    <div class="dg">

      <div class="c" style="text-align:center">
        ${meterCyberCardHtml()}
        <label class="cam" for="photo"
               ondragover="event.preventDefault();this.classList.add('dragover')"
               ondragleave="this.classList.remove('dragover')"
               ondrop="handlePhotoDrop(event)">${icon('scan')}${t('scan_photo')}</label>
        <input id="photo" type="file" accept="image/*" capture="environment" hidden onchange="readPhoto(this)">
        <button type="button" class="ghost" style="margin-top:10px;width:100%" onclick="scanSampleMeter()">
          ${t('scan_try_sample')}
        </button>
        <div class="row" style="margin-top:12px;text-align:start">
          <label for="autoSaveScan" style="margin:0">${t('scan_auto_save')}</label>
          <input id="autoSaveScan" type="checkbox" role="switch" class="switch"
                 ${autoSaveScan ? 'checked' : ''} onchange="toggleAutoSaveScan(this.checked)">
        </div>
        <img id="pv" alt="${t('scan_photo_alt')}" hidden>
        <p id="tag" class="mu" hidden></p>
        <div id="scanMeta" class="scan-meta"></div>
      </div>

      <div class="c">
        <label for="glucoseValue"><span id="scanUnitLabel">${t('scan_detected', { u: unitLabelFor(activeUnit) })}</span>
          <input id="glucoseValue" class="num" type="number" inputmode="decimal" step="any" placeholder="0" dir="ltr">
        </label>

        <b>${t('scan_unit')}</b>
        <div class="seg" id="scanUnitChips" role="group">${unitButtons}</div>

        <b>${t('scan_when')}</b>
        <div class="chips" id="contextChips" role="group">${contextButtons}</div>

        <label>${t('scan_meal')}
          <select id="scanMeal">${mealOptions('Breakfast', ['none'])}</select>
        </label>

        <label>${t('scan_notes')}
          <input id="scanNotes" placeholder="${t('scan_notes_ph')}" maxlength="200">
        </label>

        <button class="btn" onclick="saveReading()">${t('scan_save')}</button>
      </div>
    </div>`;
}

/* ----- Insulin ----- */
function insulinView() {
  const todayDoses = todayOnly(state.doses);
  const sumOf = (type) => todayDoses.filter((d) => d.type === type).reduce((sum, d) => sum + d.units, 0);

  /*
   * From Uiverse.io by ahmedyasserdev - https://uiverse.io/ahmedyasserdev/fat-warthog-51
   * MIT License, Copyright (c) ahmedyasserdev (Ahmed Yasser)
   * Adapted for DiaCare Rapid & Basal insulin cards.
   */
  const typeButtons = ['Rapid', 'Basal'].map((type) => `
    <button type="button" class="type ins-unique-card ${selectedInsulinType === type ? 'on' : ''}"
            aria-pressed="${selectedInsulinType === type}"
            onclick="chooseInsulinType('${type}', this)">
      ${artHtml(type.toLowerCase(), 'lg')}
      <div class="ins-bg-overlay"></div>
      <div class="ins-card-content">
        <div class="ins-card-title">${t('ins_' + type)}</div>
        <div class="ins-card-description">${t('ins_' + type + '_sub')}</div>
      </div>
    </button>`).join('');

  const history = state.doses.slice(-6).reverse().map((d) => `
    <div class="row">
      <span class="rowl">${artHtml(d.type.toLowerCase(), 'sm')}<span>${t('ins_' + d.type)} · ${timeAgo(d.time)}</span></span>
      <b>${d.units} u</b>
    </div>`
  ).join('') || `<p class="mu">${t('ins_none')}</p>`;

  return pageHeader(t('ins_title'), t('ins_sub')) + `
    <div class="g g2">
      ${statTile(sumOf('Rapid') + ' u', t('rapid_today'))}
      ${statTile(sumOf('Basal') + ' u', t('basal_today'))}
    </div>
    <div class="dg">
      <div class="c">
        <b>${t('ins_type')}</b>
        <div class="types" id="insulinChips" role="group">${typeButtons}</div>
        <label>${t('ins_units')}
          <input id="units" class="num" type="number" min="0" step=".5" placeholder="0" dir="ltr">
        </label>
        <button class="btn" onclick="saveDose()">${t('ins_save')}</button>
        <p class="mu">${t('ins_nocalc')}</p>
      </div>
      <div class="c">
        <h3>${t('ins_history')}</h3>
        ${history}
      </div>
    </div>`;
}

function chooseInsulinType(type, button) {
  selectedInsulinType = type;
  document.querySelectorAll('#insulinChips button').forEach((b) => {
    b.classList.toggle('on', b === button);
    b.setAttribute('aria-pressed', b === button);
  });
}

/* ----- Reminders ----- */
function remindersView() {
  const header = pageHeader(t('rem_title'), t('rem_sub'));
  if (!remindersLoaded) return header + `<p class="mu">${t('loading')}</p>`;

  // الصورة حسب النوع: قياس السكر = الجهاز، وإلا القلم
  const artFor = (kind) => artHtml(kind === 'glucose' ? 'meter' : kind);

  const rows = reminders.map((r) => `
    <div class="c row">
      <div class="rowl">
        ${artFor(r.kind)}
        <div>
          <b class="rtime" dir="ltr">${r.time}</b>
          <div class="mu">${t('kind_' + r.kind)}</div>
        </div>
      </div>
      <div class="rem-actions">
        <input type="checkbox" role="switch" class="switch" aria-label="${t('rem_enabled')}"
               ${r.enabled ? 'checked' : ''} onchange="toggleReminder(${r.id}, this.checked)">
        <button class="ghost" onclick="deleteReminder(${r.id})">${t('delete')}</button>
      </div>
    </div>`).join('') || `<div class="c mu">${t('no_reminders')}</div>`;

  const kindOptions = ['glucose', 'rapid', 'basal']
    .map((k) => `<option value="${k}">${t('kind_' + k)}</option>`).join('');

  return header + notificationCard() + `
    <div class="dg">
      <div>
        <h3>${t('my_reminders')}</h3>
        ${rows}
      </div>
      <div>
        <div class="c">
          <h3>${t('add_reminder')}</h3>
          <label>${t('kind_label')}<select id="remKind">${kindOptions}</select></label>
          <label>${t('time_label')}<input id="remTime" type="time" value="22:00" dir="ltr"></label>
          <button class="btn" onclick="addReminder()">${t('btn_add')}</button>
          <div class="btnrow" style="margin-top:12px">
            <button class="ghost" onclick="addPresets('day')">${t('preset_day')}</button>
            <button class="ghost" onclick="addPresets('night')">${t('preset_night')}</button>
          </div>
        </div>
        <div class="c">
          <p class="mu">${t('rem_how')}</p>
          <p class="mu">${t('rem_safety')}</p>
          <p class="mu"><b>${t('rem_backup')}</b></p>
        </div>
      </div>
    </div>`;
}