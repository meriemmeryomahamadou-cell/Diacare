/* ==========================================================
   api.js
   كل الاتصال بالخادم يمر من هنا.
   الأخطاء ترجع كأكواد (مثلا 'wrong_credentials') والواجهة تترجمها.
   ========================================================== */

// نفس عنوان الصفحة 
const API_URL = location.port === '8000' ? '' : `http://${location.hostname}:8000`;
const TOKEN_KEY = 'diacare-token';

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
}

function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch (e) { /* نتجاهلو */ }
}

// دالة وحدة لكل الطلبات:  await api('/api/me')
async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';

  const token = getToken();
  if (token) headers['Authorization'] = 'Bearer ' + token;

  let response;
  try {
    response = await fetch(API_URL + path, {
      method,
      headers,
      body: body === undefined ? undefined : (isForm ? body : JSON.stringify(body)),
    });
  } catch (e) {
    throw new Error('network');
  }

  let data = null;
  try { data = await response.json(); } catch (e) { /* ما كاينش JSON */ }

  if (!response.ok) {
    // الجلسة انتهت: نمسحو التوكن ونرجعو لصفحة الدخول
    if (response.status === 401 && token && typeof onSessionExpired === 'function') {
      setToken('');
      onSessionExpired();
    }

    let code = 'generic';
    if (data && typeof data.detail === 'string') code = data.detail;
    else if (data && Array.isArray(data.detail)) code = 'bad_values';
    throw new Error(code);
  }

  return data;
}