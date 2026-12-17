// Следит за страницей AlphaDate и сообщает фону, когда пришло новое сообщение.
// Источники сигнала:
//   1) в панели «Уведомления» появился новый элемент;
//   2) изменился текст списка чатов «Активный» (новое сообщение поднимает чат наверх);
//   3) в заголовке вкладки вырос счётчик непрочитанных.

(() => {
  const LOG = (...a) => console.debug('[AlphaDate звук]', ...a);
  const COOLDOWN_MS = 2500;   // не чаще одного звука за 2,5 с
  const OWN_ACTION_MS = 4000; // после вашей отправки 4 с не реагируем на изменения списка

  let lastFire = 0;
  let lastOwnAction = 0;

  function fire(reason, text) {
    const now = Date.now();
    if (now - lastFire < COOLDOWN_MS) return;
    lastFire = now;
    LOG('сигнал:', reason, text);
    try {
      chrome.runtime.sendMessage({ type: 'NEW_MESSAGE', reason, text: (text || '').trim() });
    } catch (e) { /* расширение перезагрузили — страницу надо обновить */ }
  }

  // Ваши собственные действия (Enter, кнопка «Отправить») не должны пищать.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') lastOwnAction = Date.now();
  }, true);
  document.addEventListener('click', (e) => {
    if (e.target.closest('button, [role="button"], [class*="send" i]')) lastOwnAction = Date.now();
  }, true);

  // Найти элемент без детей с точным текстом, затем подняться до крупного контейнера.
  function findLeaf(re) {
    const it = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let el = it.nextNode(); el; el = it.nextNode()) {
      if (el.childElementCount === 0 && re.test((el.textContent || '').trim())) return el;
    }
    return null;
  }
  function bigAncestor(el, minHeight) {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      if (p.getBoundingClientRect().height >= minHeight) return p;
    }
    return null;
  }

  // ---------- 1) Панель «Уведомления» ----------
  let notifPanel = null;
  let notifObserver = null;

  function attachNotifPanel() {
    if (notifPanel && document.contains(notifPanel)) return;
    const leaf = findLeaf(/^(Очистить все|Clear all)$/i);
    const panel = leaf && bigAncestor(leaf, 300);
    if (!panel) return;
    notifObserver && notifObserver.disconnect();
    notifPanel = panel;
    notifObserver = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          const txt = (n.innerText || '').trim();
          if (txt && !/^(Очистить все|Clear all)$/i.test(txt)) {
            fire('notification', txt.split('\n').slice(0, 3).join(' — '));
            return;
          }
        }
      }
    });
    notifObserver.observe(panel, { childList: true, subtree: true });
    LOG('панель уведомлений найдена', panel);
  }

  // ---------- 2) Список чатов «Активный» ----------
  let chatList = null;
  let chatSnapshot = '';
  let chatAttachedAt = 0;

  function attachChatList() {
    if (chatList && document.contains(chatList)) return;
    const leaf = findLeaf(/^(Активный|Active)$/i);
    const list = leaf && bigAncestor(leaf, 250);
    if (!list) return;
    chatList = list;
    chatSnapshot = list.innerText;
    chatAttachedAt = Date.now();
    LOG('список чатов найден', list);
  }

  function checkChatList() {
    if (!chatList || !document.contains(chatList)) return;
    const now = chatList.innerText;
    if (now === chatSnapshot) return;
    const oldLines = new Set(chatSnapshot.split('\n'));
    chatSnapshot = now;
    if (Date.now() - lastOwnAction < OWN_ACTION_MS) return;
    if (Date.now() - chatAttachedAt < 5000) return; // список ещё догружается
    // Новые строки текста = новое превью сообщения
    const added = now.split('\n').map(s => s.trim()).filter(s => s && !oldLines.has(s));
    if (added.length) fire('chat-list', added.slice(0, 3).join(' — '));
  }

  // ---------- 3) Счётчик в заголовке вкладки ----------
  function titleCount() {
    const m = document.title.match(/\((\d+)\)|^(\d+)\s/);
    return m ? Number(m[1] || m[2]) : 0;
  }
  let lastTitleCount = titleCount();
  function checkTitle() {
    const c = titleCount();
    if (c > lastTitleCount) fire('title', document.title);
    lastTitleCount = c;
  }

  // ===================== DeepSeek: кнопка «✨ Ответ» =====================

  // Раздел сайта по адресу: сендер (рассылка), шанс (первый инвайт) или обычный чат.
  function detectSection() {
    const p = location.pathname;
    if (p.startsWith('/sender')) return 'sender';
    if (p.startsWith('/chance')) return 'chance';
    if (p.startsWith('/chat'))   return 'chat';
    return 'chat'; // по умолчанию ведём себя как чат
  }

  // Вкладка сендера: 'letter' (Письма) или 'invite' (Чат/инвайт).
  // Активная вкладка подсвечена синим (её собственный фон не прозрачный).
  function detectSenderTab() {
    const tabs = [...document.querySelectorAll('*')].filter((e) =>
      e.childElementCount <= 3 &&
      /^(Chat|Letters|Чат|Письма)$/.test((e.textContent || '').trim()) &&
      e.getBoundingClientRect().top < 70 && e.getBoundingClientRect().width > 120);
    let active = '';
    for (const t of tabs) {
      const m = getComputedStyle(t).backgroundColor.match(/[\d.]+/g);
      const a = m && (m[3] === undefined ? 1 : +m[3]);
      if (a && a > 0.1) active = t.textContent.trim();
    }
    return /Letters|Письма/i.test(active) ? 'letter' : 'invite';
  }

  // Поле ввода, куда писать. На AlphaDate их два: левое — русское (туда пишем,
  // сайт сам переводит), правое — английское. Берём самое левое из полей чата.
  function findInput() {
    let areas = [...document.querySelectorAll('textarea')].filter((el) => {
      const r = el.getBoundingClientRect();
      return /chat_textarea/.test(el.className || '') && r.width > 50 && r.height > 10;
    });
    if (!areas.length) {
      // запасной вариант для изменённой вёрстки
      areas = [...document.querySelectorAll('textarea, [contenteditable="true"]')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 15 && r.bottom <= window.innerHeight + 5;
      });
    }
    areas.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    return areas[0] || null;
  }

  // Шапка: кто мужчина (клиент) и кто женщина (ваш профиль).
  function getHeader() {
    const head = [...document.querySelectorAll('div')].find((e) => /chat_head-/.test(e.className || ''));
    if (!head) return null;
    const L = head.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    // Формат: [имя,возраст] [ID ...] [город]  — сначала мужчина, затем женщина.
    const man = { name: L[0] || '', city: (L[2] && !/^ID/i.test(L[2])) ? L[2] : '' };
    const woman = { name: L[3] || '', city: (L[5] && !/^ID/i.test(L[5])) ? L[5] : '' };
    return { man, woman };
  }

  // ===================== Метки из данных сайта =====================
  // pagebridge.js (мир страницы) ставит data-атрибуты: траты, VIP, его часовой пояс.
  // Здесь только внешний вид (под цвет темы) и время мужчины.
  const MARKS_CSS = `
[class*="clmn_2_chat_block_item_left-"][data-ads-vip]::before{content:"👑";position:absolute;left:-6px;top:-8px;transform:rotate(-20deg);z-index:3;
  font-size:15px;line-height:1;filter:drop-shadow(0 1px 2px rgba(0,0,0,.55));pointer-events:none}
[data-ads-time],[data-ads-spendh]{overflow:visible!important}
[data-ads-time]::after{content:attr(data-ads-time);display:inline-block;margin-left:8px;height:20px;padding:0 10px 0 25px;border-radius:999px;vertical-align:1px;white-space:nowrap;
  font:600 11px/20px "Segoe UI",system-ui,sans-serif;letter-spacing:.2px;color:#fff;text-shadow:0 1px 1px rgba(0,0,0,.35);
  background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23e9e6ff' fill-opacity='.18' stroke='%23e9e6ff' stroke-width='2' stroke-linejoin='round'%3E%3Cpath d='M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7z'/%3E%3C/svg%3E") no-repeat 8px 50%/12px 12px,linear-gradient(180deg,rgba(255,255,255,.14),rgba(255,255,255,.03)),rgba(8,8,16,.38);
  box-shadow:inset 0 0 0 1px rgba(255,255,255,.16),0 1px 4px rgba(0,0,0,.25)}
[data-ads-time][data-ads-tpart="day"]::after{background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23fcd34d' stroke-width='2.2' stroke-linecap='round'%3E%3Ccircle cx='12' cy='12' r='4'/%3E%3Cpath d='M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4'/%3E%3C/svg%3E") no-repeat 7px 50%/13px 13px,linear-gradient(180deg,rgba(255,255,255,.14),rgba(255,255,255,.03)),rgba(8,8,16,.38)}
[data-ads-spendh]::after{content:attr(data-ads-spendh);display:inline-block;margin-left:8px;height:20px;padding:0 10px 0 25px;border-radius:999px;vertical-align:1px;white-space:nowrap;
  font:600 11px/20px "Segoe UI",system-ui,sans-serif;letter-spacing:.2px;color:#fff;text-shadow:0 1px 1px rgba(0,0,0,.35);color:#fde68a;
  background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23fcd34d' stroke-width='2'%3E%3Cellipse cx='12' cy='6' rx='7.5' ry='3'/%3E%3Cpath d='M4.5 6v5.5c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 11.5V17c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-5.5'/%3E%3C/svg%3E") no-repeat 8px 50%/12px 12px,linear-gradient(180deg,rgba(252,211,77,.16),rgba(252,211,77,.04)),rgba(8,8,16,.42);
  box-shadow:inset 0 0 0 1px rgba(252,211,77,.38),0 1px 4px rgba(0,0,0,.25)}
`;
  function ensureMarksCss() {
    if (document.getElementById('ads-marks-css') || !document.head) return;
    const st = document.createElement('style'); st.id = 'ads-marks-css'; st.textContent = MARKS_CSS;
    document.head.appendChild(st);
  }
  // Местное время мужчины открытого чата, например { hm: '23:40', part: 'вечер', day: 'вт' }.
  function manLocalTime() {
    const html = document.documentElement;
    const tz = html.getAttribute('data-ads-tz');
    const id = html.getAttribute('data-ads-tz-id');
    if (!tz || !id || !headText().includes(id)) return null;
    try {
      const parts = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, hour: '2-digit', minute: '2-digit', weekday: 'long', hourCycle: 'h23' }).formatToParts(new Date());
      const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
      const h = +get('hour');
      const part = h >= 5 && h < 12 ? 'утро' : h >= 12 && h < 17 ? 'день' : h >= 17 && h < 23 ? 'вечер' : 'ночь';
      return { hm: get('hour') + ':' + get('minute'), part, day: get('weekday') };
    } catch (e) { return null; }
  }
  // Траты по чату: pagebridge.js даёт сумму по открытому чату, показываем её в шапке, когда заходишь в чат.
  // Запоминаем, чтобы при не до конца загруженной переписке не показать меньше, чем уже видели.
  let spendMap = {};
  chrome.storage.local.get('adsSpend').then((s) => { spendMap = s.adsSpend || {}; }).catch(() => {});
  const fmtCredits = (n) => (n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1).replace('.0', '') + 'k' : String(Math.round(n)));
  let spendSaveT = 0;
  function trackSpend() {
    const raw = document.documentElement.getAttribute('data-ads-chat-spend');
    if (raw) {
      const [uid, sumS, all] = raw.split('|');
      const sum = +sumS || 0;
      const old = spendMap[uid] || 0;
      // Если загружена не вся переписка, сумма может быть неполной: не даём ей уменьшить запомненную.
      const next = all === '1' ? sum : Math.max(old, sum);
      if (uid && next !== old) {
        spendMap[uid] = next;
        const keys = Object.keys(spendMap);
        if (keys.length > 4000) for (const k of keys.slice(0, keys.length - 4000)) delete spendMap[k];
        clearTimeout(spendSaveT);
        spendSaveT = setTimeout(() => chrome.storage.local.set({ adsSpend: spendMap }).catch(() => {}), 800);
      }
    }
  }
  setInterval(trackSpend, 1500);

  function updateManTime() {
    ensureMarksCss();
    const head = document.querySelector('[class*="chat_head-"]');
    if (!head) return;
    const t = manLocalTime();
    const first = (head.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    let nameEl = head.querySelector('[data-ads-time]');
    if (!nameEl || nameEl.textContent.trim() !== first) {
      if (nameEl) nameEl.removeAttribute('data-ads-time');
      nameEl = first ? [...head.querySelectorAll('*')].find((e) => e.childElementCount === 0 && e.textContent.trim() === first) : null;
    }
    if (!nameEl) return;
    const raw = document.documentElement.getAttribute('data-ads-chat-spend');
    const spent = raw ? spendMap[raw.split('|')[0]] || 0 : 0;
    // Траты отдельной плашкой на строке с его ID (там есть место), время рядом с именем.
    const idEl = [...head.querySelectorAll('*')].find((e) => e.childElementCount === 0 && /^ID\s*\d/.test((e.textContent || '').trim()));
    // Переводчик Chrome оборачивает текст в свои элементы: снимаем метку со всех, кроме нужного, чтобы не было двойных плашек.
    for (const e of head.querySelectorAll('[data-ads-spendh]')) if (e !== idEl) e.removeAttribute('data-ads-spendh');
    for (const e of head.querySelectorAll('[data-ads-time]')) if (e !== nameEl) { e.removeAttribute('data-ads-time'); e.removeAttribute('data-ads-tpart'); }
    if (idEl) {
      const sv = spent > 0 ? 'потратил ' + fmtCredits(spent) + ' кр.' : null;
      if (!sv) idEl.removeAttribute('data-ads-spendh');
      else if (idEl.getAttribute('data-ads-spendh') !== sv) idEl.setAttribute('data-ads-spendh', sv);
    }
    const val = t ? 'у него ' + t.hm + ' · ' + t.part : null;
    const tp = t ? (t.part === 'утро' || t.part === 'день' ? 'day' : 'night') : null;
    if (!tp) nameEl.removeAttribute('data-ads-tpart');
    else if (nameEl.getAttribute('data-ads-tpart') !== tp) nameEl.setAttribute('data-ads-tpart', tp);
    if (!val) nameEl.removeAttribute('data-ads-time');
    else if (nameEl.getAttribute('data-ads-time') !== val) nameEl.setAttribute('data-ads-time', val);
  }
  setInterval(updateManTime, 2000);

  // Бесплатник («красный дед») определяется по цвету шапки:
  // красная шапка (красный канал заметно больше синего) = бесплатный, синяя = платный.
  function detectFreeUser() {
    const head = [...document.querySelectorAll('div')].find((e) => /chat_head-/.test(e.className || ''));
    if (!head) return false;
    let best = null, bestSat = -1;
    for (const el of [head, ...head.querySelectorAll('*')].slice(0, 40)) {
      const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g);
      if (!m) continue;
      const c = m.map(Number);
      const a = c[3] === undefined ? 1 : c[3];
      if (a < 0.3) continue;
      const sat = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
      if (sat > bestSat) { bestSat = sat; best = c; }
    }
    return !!best && best[0] > best[2] + 25; // красный заметно преобладает над синим
  }

  // Последние сообщения с ролями. left=он, right=вы.
  // Чьё сообщение: несколько признаков по очереди, чтобы не перепутать.
  function messageRole(el, boxMid) {
    const cls = el.className.toString();
    // 1) Модификатор сайта: left = мужчина, right = ты.
    const mod = (cls.match(/(?:^|\s|_)(left|right)(?:-|\s|$)/) || [])[1];
    if (mod) return mod === 'left' ? 'man' : 'me';
    // 2) Аватар рядом с сообщением: фото мужчин лежат на men-images.
    const ava = [...el.querySelectorAll('img')].find((i) => {
      const r = i.getBoundingClientRect();
      return r.width > 0 && r.width <= 60;
    });
    if (ava && /(^|[^o])men-images/.test(ava.src)) return 'man';
    if (ava && /women|woman/.test(ava.src)) return 'me';
    return 'me';
  }
  function collectMessages(limit = 20) {
    const box = findScrollBox();
    const br = box ? box.getBoundingClientRect() : null;
    const boxMid = br && br.width ? (br.left + br.right) / 2 : 0;
    const msgs = [...document.querySelectorAll('div')]
      .filter((e) => /clmn_3_chat_message-/.test(e.className || ''));
    const rows = msgs.map((el) => {
      const role = messageRole(el, boxMid);
      let txt = ((el.querySelector('[class*="message_text"]') || el).innerText || '');
      txt = txt.replace(/\d{1,2}:\d{2}\s*(утра|дня|вечера|ночи|am|pm)?/gi, '').replace(/\d{1,2}\/\d{1,2}(\s*\(\d{1,2}:\d{2}\))?/g, '').replace(/\s+/g, ' ').trim();
      if (txt.length <= 1) {
        // Фото/видео без текста тоже часть разговора.
        const video = el.querySelector('video, [class*="video"]');
        const big = [...el.querySelectorAll('img')].some((i) => i.getBoundingClientRect().width > 80);
        if (video) txt = role === 'man' ? '(прислал видео, что на нём, неизвестно)' : '(ты отправила видео, что на нём, неизвестно)';
        else if (big) txt = role === 'man' ? '(прислал фото, что на нём, неизвестно)' : '(ты отправила фото, что на нём, неизвестно)';
      }
      return { role, txt };
    }).filter((m) => m.txt.length > 1);
    return rows.slice(-limit);
  }

  // Вставить текст так, чтобы React (управляемое поле AlphaDate) это «увидел».
  function setInputValue(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      // Сбросить внутренний трекер React, иначе он решит, что значение не менялось.
      if (el._valueTracker) el._valueTracker.setValue(text + '_');
      setter.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      // Подстраховка: вызвать обработчик onChange React напрямую.
      const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
      if (key && el[key] && typeof el[key].onChange === 'function') {
        try {
          el[key].onChange({
            target: el, currentTarget: el, nativeEvent: new Event('input'),
            preventDefault() {}, stopPropagation() {}, persist() {}
          });
        } catch (e) { /* другая версия React */ }
      }
    } else {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    }
  }

  // Контейнер с лентой сообщений (он же прокручивается).
  function findScrollBox() {
    return [...document.querySelectorAll('div')].find((e) => /chat_scroll/.test(e.className || '')) || null;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Прокрутить ленту вверх, чтобы сайт догрузил старые сообщения.
  // Останавливаемся, когда история перестаёт расти, или по лимиту итераций.
  // История больше не подгружается прокруткой: читаем то, что уже на экране, максимум 20 последних сообщений.
  // (Прокрутка вверх уводила ленту, и модель отвечала на старое.)
  const CONTEXT_MESSAGES = 20;
  async function autoScrollHistory() { /* отключено намеренно */ }
  function contextMessages() {
    return collectMessages(CONTEXT_MESSAGES);
  }

  // Собрать всё, что нужно модели: раздел, профили, переписку.
  function collectContext() {
    const section = detectSection();
    let mode = section;
    if (section === 'sender') {
      mode = detectSenderTab() === 'letter' ? 'sender_letter' : 'sender_invite';
    }
    const header = getHeader() || { man: {}, woman: {} };
    const free = detectFreeUser();
    const messages = contextMessages();
    const manName = ((header.man && header.man.name) || '').split(',')[0].trim();
    const myName = ((header.woman && header.woman.name) || '').split(',')[0].trim();
    const transcript = messages
      .map((m) => (m.role === 'man' ? '[ОН' + (manName ? ' · ' + manName : '') + '] ' : '[Я' + (myName ? ' · ' + myName : '') + '] ') + m.txt)
      .join('\n')
      .slice(-15000);
    const last = messages[messages.length - 1];
    const lastRole = last ? last.role : null;               // 'man' | 'me'
    const lastMine = [...messages].reverse().find((m) => m.role !== 'man');
    // Его ПОСЛЕДНИЙ БЛОК: все его сообщения подряд в конце (он часто пишет 2–3 подряд, смысл размазан по всем).
    let end = messages.length - 1;
    while (end >= 0 && messages[end].role !== 'man') end--;       // пропускаем наши сообщения после него
    let start = end;
    while (start > 0 && messages[start - 1].role === 'man') start--;
    const lastManBlock = end >= 0 ? messages.slice(start, end + 1).map((m) => m.txt).join('\n') : '';
    // Сколько твоих сообщений уже ушло после его последнего (2+ значит, разговор ушёл дальше).
    const mineAfter = end >= 0 ? messages.length - 1 - end : messages.length;
    return {
      section, mode, header, free, messages, transcript, lastRole, mineAfter, manTime: manLocalTime(),
      lastMan: lastManBlock, lastMine: lastMine ? lastMine.txt : ''
    };
  }

  // ===================== Профиль мужчины =====================
  // Открываем /profile-man/<ID> в скрытом окне, читаем текст профиля и закрываем. Кэш на время работы вкладки.
  const profileCache = new Map();
  // В шапке чата два ID: сначала мужчины, потом твоей анкеты.
  const headIds = () => [...headText().matchAll(/ID\s*(\d{5,})/g)].map((m) => m[1]);
  async function getProfile(kind, id) {
    if (!id) return '';
    id = kind + ':' + id;
    if (profileCache.has(id)) return profileCache.get(id);
    const fr = document.createElement('iframe');
    const rawId = id.split(':')[1];
    fr.src = '/profile-' + kind + '/' + rawId;
    Object.assign(fr.style, {
      position: 'fixed', left: '-10000px', top: '0', width: '1200px', height: '900px',
      opacity: '0', pointerEvents: 'none', border: '0'
    });
    document.body.appendChild(fr);
    let text = '';
    try {
      for (let i = 0; i < 40; i++) {           // до ~12 секунд
        await sleep(300);
        const d = fr.contentDocument;
        if (!d || !d.body) continue;
        const el = d.querySelector('[class*="profile_' + kind + '"]') || d.body;
        if ((el.innerText || '').includes(rawId) && (el.innerText || '').length > 300) {
          await sleep(600);                      // дать дорисоваться
          text = (d.querySelector('[class*="profile_' + kind + '"]') || d.body).innerText || '';
          break;
        }
      }
    } catch (e) { /* профиль не прочитался — обойдёмся без него */ }
    finally { fr.remove(); }
    // Блок «идеальная пара / параметры девушки» (рост, возраст «от 0 до 0» и т.п.) — это не о нём, выкидываем целиком.
    {
      const lines = text.split('\n');
      const cut = lines.findIndex((s) => /^(my perfect match|girl.?s appearance|моя идеальная пара|идеальная пара|внешность девушки)/i.test(s.trim()));
      if (cut >= 0) text = lines.slice(0, cut).join('\n');
    }
    text = text.split('\n').map((s) => s.trim())
      .filter((s) => s && !/not specified|не указан|from 0 to 0|от 0 до 0|^\S[^:]{0,40}:\s*$/i.test(s) &&
        !/^(go to chat|go to letter|go to photo|go to video|перейти в чат|перейти к письму|перейти к фото|перейти к видео|онлайн|online|menu|меню|all chats|все чаты|unanswered|без ответа|favorites|избранное|dialogues|диалоги|personal|персональный|chance|шанс|maybe|возможно|special|специальный|letters|письма|posts|посты|сообщения|about me|обо мне|blog|блог)$/i.test(s))
      .join('\n').slice(0, 2000);
    // Только имя/ID/зодиак/рост без живого текста — модели нечего взять, лучше без анкеты.
    // Живое в анкете: хобби, работа, образование, цель на сайте или свободный текст о себе. Остальное (имя, ID, дата, рост, зодиак) не повод для инвайта.
    const meaningful = text.split('\n').filter((s) =>
      /^(hobby|хобби|job|profession|профессия|education|образование|purpose|цель)/i.test(s) ||
      (s.length > 40 && !/:/.test(s.slice(0, 30)) && !/days till|дней до|\d{5,}/i.test(s) && s !== s.toUpperCase()));
    if (!meaningful.length) text = '';
    profileCache.set(id, text);
    return text;
  }
  // Запрос с профилем мужчины (для всего, кроме сендера — там адресата нет).
  async function dsRequestFull(ctx, instruction) {
    const req = dsRequest(ctx, instruction);
    if (ctx.section !== 'sender') {
      const [man, woman] = headIds();
      req.profile = await getProfile('man', man);
      req.womanProfile = await getProfile('woman', woman);
    }
    return req;
  }

  // Запрос к DeepSeek из контекста чата (одинаковый для кнопки, автоответа и автопилота).
  function dsRequest(ctx, instruction) {
    // В обычном чате без переписки пишем как первый инвайт.
    let mode = ctx.mode;
    if (mode === 'chat' && !ctx.transcript) mode = 'chance';       // переписки нет — первый инвайт
    else if (mode === 'chance' && ctx.transcript) mode = 'chat';   // в «Шансе» уже писали — продолжение
    return {
      type: 'DEEPSEEK', mode, free: ctx.free, manTime: ctx.manTime || null,
      man: ctx.header.man, woman: ctx.header.woman,
      transcript: ctx.transcript, lastRole: ctx.lastRole,
      lastMan: ctx.lastMan, lastMine: ctx.lastMine, mineAfter: ctx.mineAfter,
      instruction: instruction || ''
    };
  }

  // Короткая подпись, кого касается черновик (для Telegram).
  function whoLabel(ctx) {
    const sec = ctx.mode === 'sender_letter' ? 'Сендер: письмо'
      : ctx.mode === 'sender_invite' ? 'Сендер: инвайт'
      : ctx.section === 'chance' ? 'Шанс' : 'Чат';
    const man = ctx.header && ctx.header.man && ctx.header.man.name ? ctx.header.man.name : '';
    return sec + (man ? (' · ' + man) : '') + (ctx.free ? ' 🔴' : '');
  }

  // ===================== Отправка на сайте =====================
  // Вставить текст, нажать стрелку перевода (рус -> англ), затем «Отправить».
  async function doSiteSend(draft) {
    const input = findInput();
    if (!input) return false;
    setInputValue(input, draft);
    // Английское поле: очищаем старый перевод, чтобы не отправить чужой текст.
    const fields = [...document.querySelectorAll('textarea')].filter((e) => /chat_textarea/.test(e.className || '') && e !== input);
    const before = fields.map((f) => f.value);
    fields.forEach((f) => { if (f.value) setInputValue(f, ''); });
    await sleep(300);
    // Стрелок две: сверху ⇄ (смена языков), напротив полей → (перевод). Берём ту, что на уровне поля ввода.
    const ir = input.getBoundingClientRect();
    const arrows = [...document.querySelectorAll('div[class*="chat_textarea_translate_arrow-"]')];
    const arrow = arrows.find((a) => {
      const r = a.getBoundingClientRect();
      const cy = r.top + r.height / 2;
      return cy >= ir.top && cy <= ir.bottom;
    }) || arrows[arrows.length - 1];
    if (arrow) arrow.click();
    // Ждём НОВЫЙ английский перевод (до 8 секунд): не пустой и не равный старому тексту.
    const fresh = () => fields.some((f, i) => f.value.trim() && f.value !== before[i]);
    for (let i = 0; i < 40; i++) {
      await sleep(200);
      if (fresh()) break;
    }
    if (!fresh()) return false; // нового перевода нет — не отправляем
    if (findInput() && findInput().value.trim() !== draft.trim()) return false; // текст в поле подменили — не отправляем
    const send = document.querySelector('[class*="chat_bottom_send_btn"]');
    if (!send) return false;
    send.click();
    return true;
  }

  // ===================== Telegram-подтверждение =====================
  let tgSettings = { tgApprove: false, tgAuto: false, tgPilot: false };
  chrome.storage.local.get(['tgApprove', 'tgAuto', 'tgPilot']).then((s) => Object.assign(tgSettings, s));
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if ('tgApprove' in ch) tgSettings.tgApprove = ch.tgApprove.newValue;
    if ('tgAuto' in ch) tgSettings.tgAuto = ch.tgAuto.newValue;
    if ('tgPilot' in ch) {
      tgSettings.tgPilot = ch.tgPilot.newValue;
      if (tgSettings.tgPilot) pilotStart(); else pilotStop();
    }
    if ('pilotRound' in ch && !ch.pilotRound.newValue) { // «Начать круг заново»
      pilot.processed = new Map(); pilot.chatDoneAt = 0; pilot.chanceDoneNotified = false;
    }
  });

  const tgNotify = (text) => chrome.runtime.sendMessage({ type: 'TG_NOTIFY', text }).catch(() => {});

  const TG = {
    pending: new Map(), // id -> { draft, url, resolve? }

    async ask(draft, ctx) {
      const res = await approvalWithCleanShot({ type: 'TG_APPROVAL', text: draft, who: whoLabel(ctx) });
      if (res && res.ok) this.pending.set(res.id, { draft, url: location.href });
      return res;
    },

    // Для автопилота: спросить и дождаться решения.
    // Возвращает 'ok' | 're' | 'no' | 'timeout' | 'stop' | 'error'.
    async askAndWait(draft, ctx, timeoutMs) {
      const res = await approvalWithCleanShot({ type: 'TG_APPROVAL', text: draft, who: whoLabel(ctx) });
      if (!res || !res.ok) { LOG('Telegram: ' + (res ? res.error : 'нет ответа')); return 'error'; }
      return new Promise((resolve) => {
        const timer = setTimeout(() => { this.pending.delete(res.id); resolve('timeout'); }, timeoutMs);
        this.pending.set(res.id, {
          draft, url: location.href,
          resolve: (a) => { clearTimeout(timer); resolve(a); }
        });
      });
    },

    // Снять все ожидания автопилота (при остановке).
    cancelPilotWaits() {
      for (const [id, p] of this.pending) {
        if (p.resolve) { this.pending.delete(id); p.resolve('stop'); }
      }
    },

    async poll() {
      let res;
      try { res = await chrome.runtime.sendMessage({ type: 'TG_POLL' }); }
      catch (e) { return; }
      if (!res || !res.ok || !res.decisions) return;
      for (const d of res.decisions) {
        if (d.action === 'pilot_on') { chrome.storage.local.set({ tgPilot: true }); continue; }
        if (d.action === 'pilot_off') {
          if (!pilot.running) tgNotify('⏸ Автопилот и так выключен.');
          chrome.storage.local.set({ tgPilot: false });
          continue;
        }
        if (d.action === 'pilot_status') { tgNotify(pilotStatusText()); continue; }
        const p = this.pending.get(d.id);
        if (!p) continue;
        this.pending.delete(d.id);
        if (p.resolve) { p.resolve(d.action); continue; } // решение ждёт автопилот
        if (d.action === 'ok') await this.approve(p);
        else if (d.action === 're') await this.regen();
        // 'no' — просто забываем черновик
      }
    },

    async approve(p) {
      if (location.href !== p.url) { tgNotify('⚠️ Не отправил: открыт уже другой чат.'); return; }
      const ok = await doSiteSend(p.draft);
      tgNotify(ok ? '📨 Отправлено на сайте.' : '⚠️ Не нашёл поле/кнопку отправки на сайте.');
    },

    async regen() {
      try {
        const ctx = collectContext();
        const res = await chrome.runtime.sendMessage(await dsRequestFull(ctx));
        if (res && res.ok) {
          const input = findInput();
          if (input) setInputValue(input, res.text);
          await this.ask(res.text, ctx);
        }
      } catch (e) { /* пропускаем */ }
    }
  };

  // Авто-ответ в открытом чате (работает, только если автопилот выключен).
  let lastAutoSig = '';
  async function checkAutoReply() {
    if (!tgSettings.tgAuto || pilot.running) return;
    if (detectSection() !== 'chat') return;
    const msgs = collectMessages(80);
    if (!msgs.length) return;
    const last = msgs[msgs.length - 1];
    const sig = location.href + '|' + msgs.length + '|' + last.txt.slice(0, 40);
    if (sig === lastAutoSig) return;               // ничего нового
    lastAutoSig = sig;
    if (last.role !== 'man') return;               // отвечаем только на его сообщение
    for (const p of TG.pending.values()) if (p.url === location.href) return;
    try {
      const ctx = collectContext();
      const res = await chrome.runtime.sendMessage(await dsRequestFull(ctx));
      if (res && res.ok) {
        const input = findInput();
        if (input) setInputValue(input, res.text);
        await TG.ask(res.text, ctx);
      }
    } catch (e) { /* пропускаем */ }
  }

  // ===================== Автопилот =====================
  // Сам выбирает мужчину по времени:
  //  1) кто только что написал тебе (его сообщение последнее) — самые свежие сверху списка;
  //  2) иначе с самого низа «Все чаты» вверх — кому ещё не писали в этом круге.
  // Пишет заготовку, шлёт скрин + текст в Telegram и ждёт твоего решения.
  const PILOT_WAIT_MS = 10 * 60 * 1000; // сколько ждать решения в Telegram
  const pilot = { running: false, gen: 0, processed: new Map(), current: null, sent: 0, skipped: 0 };

  // «Круг» (кому уже писали сегодня) хранится в storage, чтобы пережить F5.
  async function pilotLoadRound() {
    const { pilotRound } = await chrome.storage.local.get('pilotRound');
    const today = new Date().toDateString();
    pilot.processed = pilotRound && pilotRound.day === today
      ? new Map(Object.entries(pilotRound.items || {}))
      : new Map();
  }
  function markDone(c) {
    pilot.processed.set(c.key, c.time);
    chrome.storage.local.set({
      pilotRound: { day: new Date().toDateString(), items: Object.fromEntries(pilot.processed) }
    });
  }

  // Карточки списка чатов (только сами карточки, без вложенных частей).
  function listCards() {
    return [...document.querySelectorAll('div')]
      .filter((e) => /(^|\s)clmn_2_chat_block_item-[A-Za-z0-9]+/.test(e.className || ''));
  }
  function cardInfo(card, section) {
    const q = (s) => card.querySelector('[class*="' + s + '"]');
    const txt = (el) => (el ? (el.innerText || '').trim() : '');
    const man = txt(q('chat_block_item_middle_name'));
    const time = txt(q('chat_block_item_middle_time'));
    const textEl = q('chat_block_item_middle_text');
    const fromMan = !!(textEl && /from_man/.test(textEl.className || '')); // последним писал он
    const womanId = txt(q('chat_block_item_profile_id'));
    return { card, man, time, fromMan, section: section || 'chat', key: (section || 'chat') + '|' + man + '|' + womanId };
  }

  function findListBox() {
    const first = listCards()[0];
    let el = first && first.parentElement;
    while (el && el !== document.body) {
      const st = getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 10) return el;
      el = el.parentElement;
    }
    return null;
  }
  // Докрутить список до самого низа, чтобы подгрузились все чаты.
  async function loadWholeList(maxSteps = 25) {
    const box = findListBox();
    if (!box) return;
    let prev = -1;
    for (let i = 0; i < maxSteps; i++) {
      box.scrollTop = box.scrollHeight;
      await sleep(500);
      const n = listCards().length;
      if (n === prev) break;
      prev = n;
    }
  }

  // Открыть раздел меню: 'chat' = «Все чаты», 'chance' = «Шанс» (по классу, не зависит от языка).
  async function ensureSection(name) {
    const items = [...document.querySelectorAll('[class*="clmn_1_menu_item-"]')];
    const re = name === 'chance' ? /(^|\s)matches-[A-Za-z0-9]+/ : /(^|\s)chat-[A-Za-z0-9]+/;
    const txt = name === 'chance' ? /^(Шанс|Chance)$/i : /^(Все чаты|All chats)$/i;
    const item = items.find((e) => re.test(e.className || '')) ||
      items.find((e) => txt.test((e.innerText || '').trim()));
    if (item && !/(^|\s)active/.test(item.className || '')) { item.click(); await sleep(2000); }
  }

  const cardsIn = (section) => listCards().map((c) => cardInfo(c, section)).filter((c) => c.man);

  // Свежие: кто только что написал в «Все чаты» (смотрим верх списка).
  async function pickFresh() {
    const box = findListBox();
    if (box) { box.scrollTop = 0; await sleep(400); }
    // Если ему уже отвечали, но он написал снова (время сменилось) — снова в приоритете.
    return cardsIn('chat').find((c) => c.fromMan && pilot.processed.get(c.key) !== c.time) || null;
  }
  // С самого низа списка вверх — кому ещё не писали в этом круге.
  async function pickBottom(section) {
    await loadWholeList();
    const cards = cardsIn(section);
    for (let i = cards.length - 1; i >= 0; i--) {
      if (!pilot.processed.has(cards[i].key)) return cards[i];
    }
    return null;
  }

  // Порядок: свежие → «Все чаты» снизу вверх → «Шанс» снизу вверх.
  const CHAT_RESCAN_MS = 10 * 60 * 1000; // как часто перепроверять «Все чаты» целиком, когда они прописаны
  async function pickNext() {
    await ensureSection('chat');
    const fresh = await pickFresh();
    if (fresh) return fresh;
    if (Date.now() - (pilot.chatDoneAt || 0) > CHAT_RESCAN_MS) {
      const c = await pickBottom('chat');
      if (c) return c;
      pilot.chatDoneAt = Date.now();
      tgNotify('✅ «Все чаты» прописаны, перехожу в «Шанс».');
    }
    await ensureSection('chance');
    const ch = await pickBottom('chance');
    if (ch) { pilot.chanceDoneNotified = false; return ch; }
    if (!pilot.chanceDoneNotified) { pilot.chanceDoneNotified = true; tgNotify('✅ «Шанс» тоже прописан. Жду новых сообщений.'); }
    return null;
  }

  function headText() {
    const h = [...document.querySelectorAll('div')].find((e) => /chat_head/.test(e.className || ''));
    return h ? (h.innerText || '') : '';
  }
  // Открыть чат по карточке и дождаться, пока он загрузится.
  async function openCard(c) {
    const nm = c.man.split(',')[0].trim();
    const before = location.href;
    const alreadyOpen = /\/(chat|chance)\/./.test(before) && headText().includes(nm);
    const target = c.card.querySelector('[class*="chat_block_item_middle"]') || c.card;
    target.click();
    for (let i = 0; i < 25; i++) {
      await sleep(400);
      if ((alreadyOpen || location.href !== before) && headText().includes(nm) && findInput()) {
        await sleep(1000); // дать сообщениям догрузиться
        return true;
      }
    }
    return false;
  }

  // Почему этот чат не стоит прописывать (или пустая строка).
  let pilotSkipDead = false; // галочка в настройках, по умолчанию пишем всем
  chrome.storage.local.get('pilotSkipDead').then((s) => { pilotSkipDead = !!s.pilotSkipDead; }).catch(() => {});
  chrome.storage.onChanged.addListener((ch) => { if ('pilotSkipDead' in ch) pilotSkipDead = !!ch.pilotSkipDead.newValue; });
  const MAX_UNANSWERED = 3;   // столько твоих сообщений подряд без ответа
  const MAX_AWAY_DAYS = 7;    // столько дней он не заходил
  function deadChatReason() {
    // «Замечено 11 месяцев назад» / «Seen 3 days ago» под лентой сообщений.
    const seenEl = [...document.querySelectorAll('div, span')].find((e) => e.childElementCount === 0 && /^(Замечено|Seen|Last seen)\b/i.test((e.textContent || '').trim()));
    const seen = seenEl ? seenEl.textContent.trim() : '';
    if (/(месяц|год|лет\b|month|year)/i.test(seen)) return 'не заходил давно (' + seen.toLowerCase() + ')';
    const d = seen.match(/(\d+)\s*(дн|день|дня|day)/i);
    if (d && +d[1] >= MAX_AWAY_DAYS) return 'не заходил ' + d[1] + ' дн.';
    const msgs = collectMessages(30);
    let mine = 0;
    for (let i = msgs.length - 1; i >= 0 && msgs[i].role === 'me'; i--) mine++;
    if (msgs.length && mine >= MAX_UNANSWERED && mine === Math.min(msgs.length, mine)) return 'не отвечает на ' + mine + ' твоих сообщения подряд';
    return '';
  }

  async function pilotLoop(gen) {
    const alive = () => pilot.running && pilot.gen === gen;
    await pilotLoadRound();
    tgNotify('▶️ Автопилот работает. Команды: /stop остановить, /status статус, /go запустить.');
    while (alive()) {
      try {
        const next = await pickNext();
        if (!alive()) break;
        if (!next) { pilot.current = null; await sleep(20000); continue; } // все прописаны, ждём новых
        pilot.current = next.man;
        if (!(await openCard(next))) { markDone(next); continue; }
        const chatUrl = location.href;
        await autoScrollHistory(8);
        // Бесполезные чаты пропускаем, не спрашивая: давно не заходил или молчит на много твоих сообщений подряд.
        const why = deadChatReason();
        if (why && pilotSkipDead) { pilot.skipped++; markDone(next); tgNotify('⏭ ' + next.man + ': ' + why + ', пропустил'); await sleep(1500); continue; }

        let action = 're';
        let draft = '';
        while (action === 're' && alive()) {
          const ctx = collectContext();
          const res = await chrome.runtime.sendMessage(await dsRequestFull(ctx));
          if (!res || !res.ok) {
            tgNotify('⚠️ DeepSeek: ' + (res ? res.error : 'нет ответа'));
            action = 'error';
            break;
          }
          draft = res.text;
          const input = findInput();
          if (input) setInputValue(input, draft);
          action = await TG.askAndWait(draft, ctx, PILOT_WAIT_MS);
        }

        if (action === 'error') {
          // Telegram не подключён или DeepSeek не отвечает — останавливаемся, а не крутимся вхолостую.
          chrome.storage.local.set({ tgPilot: false });
          alert('Автопилот остановлен: не получилось написать в Telegram или получить ответ DeepSeek. ' +
                'Проверь в настройках расширения «Подключить» и «Тест».');
          break;
        }
        if (action === 'ok') {
          // Если ты успел переключить чат — вернёмся в нужный.
          let ok = location.href === chatUrl || (await openCard(next));
          if (ok) ok = await doSiteSend(draft);
          if (ok) pilot.sent++;
          tgNotify(ok ? '📨 Отправлено: ' + next.man : '⚠️ Не смог отправить: ' + next.man);
        } else {
          const input = findInput();
          if (input && location.href === chatUrl) setInputValue(input, '');
          if (action === 'no' || action === 'timeout') pilot.skipped++;
          if (action === 'timeout') tgNotify('⏭ 10 минут без ответа, пропустил: ' + next.man);
        }
        if (action !== 'stop') markDone(next);
        await sleep(2500);
      } catch (e) {
        if (/context invalidated/i.test(String(e && e.message || e))) { pilot.running = false; return; }
        await sleep(5000);
      }
    }
  }

  let pilotStarting = false;
  async function pilotStart() {
    if (pilot.running || pilotStarting) return;
    if (document.hidden) return; // запускаемся только в видимой вкладке (её можно сфотографировать)
    pilotStarting = true;
    try {
      // Автопилот работает только в одной вкладке AlphaDate.
      const r = await chrome.runtime.sendMessage({ type: 'PILOT_CLAIM' });
      if (!r || !r.ok) return;
      pilot.running = true;
      const gen = ++pilot.gen;
      updatePilotBtn();
      pilotLoop(gen).finally(() => {
        if (pilot.gen !== gen) return;
        pilot.running = false;
        updatePilotBtn();
        chrome.runtime.sendMessage({ type: 'PILOT_RELEASE' }).catch(() => {});
      });
    } catch (e) { /* расширение перезагружено */ }
    finally { pilotStarting = false; }
  }
  function pilotStop() {
    if (pilot.running) tgNotify('⏸ Автопилот остановлен.');
    pilot.running = false;
    pilot.gen++;
    TG.cancelPilotWaits();
    updatePilotBtn();
    chrome.runtime.sendMessage({ type: 'PILOT_RELEASE' }).catch(() => {});
  }
  function pilotStatusText() {
    return (pilot.running ? '▶️ Автопилот работает' : '⏸ Автопилот выключен') +
      '\nСейчас: ' + (pilot.current || 'жду новых сообщений') +
      '\nОтправлено: ' + pilot.sent + ', пропущено: ' + pilot.skipped +
      '\nСегодня уже обработано чатов: ' + pilot.processed.size;
  }

  // ===================== Темы: панель + перекраска синих элементов сайта =====================
  // Тёмные темы: светлый сайт становится тёмным в цвете темы (фон, текст, рамки, иконки).
  const THEMES = {
    classic: { hue: null, bg1: '#1c1e2a', bg2: '#11121a', btn: 'linear-gradient(135deg,#6366f1,#a855f7)', accent: '#7c83ff', accent2: '#c084fc', glyph: 'spark', fx: 'sparkles' },
    black:   { hue: 0, sat: 0, dim: 0.35, border: 0.55, accHue: 0, accSat: 0, bg1: '#0a0a0a', bg2: '#020202', btn: 'linear-gradient(135deg,#3f3f46,#18181b)', accent: '#a1a1aa', accent2: '#3f3f46', glyph: 'skull', fx: 'skulls' },
    violet:  { hue: 272, accHue: 284, bg1: '#21163a', bg2: '#0f0a1c', btn: 'linear-gradient(135deg,#8b5cf6,#d946ef)', accent: '#a855f7', accent2: '#ec4899', glyph: 'spark', fx: 'sparkles' },
    green:   { hue: 152, accHue: 145, bg1: '#0f2419', bg2: '#06110b', btn: 'linear-gradient(135deg,#22c55e,#0d9488)', accent: '#22c55e', accent2: '#14b8a6', glyph: 'gem', fx: 'fireflies' }
  };
  // Старые темы из прошлых версий.
  const THEME_ALIAS = { rose: 'violet', gold: 'violet', ocean: 'green', emerald: 'green' };
  let accHue = null, accSat = 1, curTheme = 'classic';
  function tintA(s, l, a) {
    return 'hsla(' + accHue + ',' + Math.round(Math.min(1, s) * accSat * 100) + '%,' + (Math.round(l * 1000) / 10) + '%,' + a + ')';
  }
  let themeHue = null;
  // Ползунки из настроек: 50 = как задумано темой.
  let tune = { bg: 50, contrast: 50, border: 50, text: 50 };
  const tuneK = (v, lo, hi) => { v = v == null ? 50 : +v; return v <= 50 ? lo + (1 - lo) * v / 50 : 1 + (hi - 1) * (v - 50) / 50; };
  let tuneContrast = 1, tuneText = 1;
  function tintS(s, l, a) { return tint(s, Math.min(0.9, Math.max(0, 0.015 + (l - 0.015) * tuneContrast)), a); }
  let themeSat = 1, themeDim = 1, themeBorder = 1, themeBorderSat = 0.25;
  let themeObserver = null;
  const themeQueue = new Set();
  let themeTimer = null;

  function parseRgb(s) {
    const m = String(s).match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] } : null;
  }
  function toHsl({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) return { h: 0, s: 0, l };
    const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s, l };
  }
  // Цвет в оттенке темы (у чёрной темы насыщенность 0, то есть оттенки серого).
  function tint(s, l, a) {
    return 'hsla(' + themeHue + ',' + Math.round(s * themeSat * 100) + '%,' + (Math.round(l * 1000) / 10) + '%,' + a + ')';
  }
  function shifted(value, prop) {
    const c = parseRgb(value);
    if (!c || c.a < 0.05) return null;
    const { h, s, l } = toHsl(c);
    const accent = h >= 170 && h <= 250 && s >= 0.25 && l >= 0.1 && l <= 0.8; // синие/бирюзовые акценты сайта
    const dim = themeDim; // чёрная тема темнее
    if (prop === 'background-color') {
      if (accent) return tintA(Math.max(s, 0.55), Math.min(Math.max(l, 0.26), 0.4), c.a);
      if (l > 0.8 && s < 0.3) return tintS(0.3, (0.07 + (l - 0.8) * 0.5) * dim, c.a);       // белые и светлые поверхности
      if (l > 0.8) {
        // Светлые цветные: его пузыри почти белые (l≈0.97) -> тёмные; твои голубые (l≈0.89) -> светлее и в цвете темы.
        const k = Math.min(1, Math.max(0, (0.98 - l) / 0.1));
        return tintS(0.3 + k * 0.4, 0.13 * dim + k * 0.12, c.a);
      }
      if (s < 0.3 && l >= 0.32) return tintS(0.25, (0.16 + (l - 0.32) * 0.25) * dim, c.a);  // серые плашки
      if (s < 0.3) return tintS(0.3, Math.max(l, 0.045) * dim, c.a);                      // уже тёмное
      return null;
    }
    if (prop === 'border-color') {
      if (accent) return tintA(Math.max(s, 0.5), Math.min(Math.max(l, 0.3), 0.5), c.a);
      if (l > 0.6 || s < 0.3) return tint(themeBorderSat, 0.26 * themeBorder, c.a);
      return null;
    }
    // Текст и иконки: тёмное -> светлое, синие акценты -> светлый оттенок темы.
    if (accent && s >= 0.45) return tintA(Math.max(s, 0.6), Math.max(l, 0.7), c.a);
    if (s < 0.45 && l < 0.8) return tint(0.12, Math.min(0.98, (0.93 - l * 0.35) * tuneText), c.a);
    return null;
  }
  // Перекраска через стили: читаем правила сайта и подкладываем свои тёмные с !important.
  // Так новые элементы, всплывашки, наведение и загрузка сразу тёмные, без белой вспышки.
  function applyTheme(name) {
    name = THEME_ALIAS[name] || name;
    if (!THEMES[name]) name = 'classic';
    curTheme = name;
    const t = THEMES[name];
    const root = document.documentElement;
    for (const k of ['bg1', 'bg2', 'btn', 'accent', 'accent2']) root.style.setProperty('--ads-' + k, t[k]);
    const dock = document.getElementById('ads-dock');
    if (dock) paintDockTheme(dock);
    restoreSite();
    themeHue = t.hue;
    themeSat = t.sat == null ? 1 : t.sat;
    themeDim = t.dim == null ? 1 : t.dim;
    themeBorder = t.border == null ? (themeSat ? 1 : 0.9) : t.border;
    themeBorderSat = t.borderSat == null ? 0.25 : t.borderSat;
    themeDim *= tuneK(tune.bg, 0.4, 2.2);
    themeBorder *= tuneK(tune.border, 0, 2.5);
    tuneContrast = tuneK(tune.contrast, 0.5, 2);
    tuneText = tuneK(tune.text, 0.7, 1.1);
    accHue = t.accHue == null ? t.hue : t.accHue;
    accSat = t.accSat == null ? 1 : t.accSat;
    applyAccent(root);
    applyLook();
    if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
    if (themeHue == null || !document.body) return;
    buildThemeCss();
    document.querySelectorAll('[style]').forEach(recheck);
    themeObserver = new MutationObserver((list) => {
      let sheets = false;
      for (const m of list) {
        if (m.type === 'childList') {
          m.addedNodes.forEach((n) => {
            if (n.nodeType !== 1) return;
            if (/^(STYLE|LINK)$/.test(n.tagName) && !/^ads-/.test(n.id)) sheets = true;
            else themeQueue.add(n);
          });
        } else if (m.target.nodeType === 1) themeQueue.add(m.target);
      }
      if (sheets) { clearTimeout(themeCssTimer); themeCssTimer = setTimeout(buildThemeCss, 150); }
      if (themeQueue.size && !themeTimer) themeTimer = setTimeout(flushTheme, 60);
    });
    themeObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
  }
  let themeCssTimer = null;
  function flushTheme() {
    themeTimer = null;
    if (themeHue == null) { themeQueue.clear(); return; }
    const items = [...themeQueue]; themeQueue.clear();
    for (const el of items) {
      if (!el.isConnected) continue;
      if (el.hasAttribute('style')) recheck(el);
      el.querySelectorAll('[style]').forEach(recheck);
    }
    if (themeObserver) themeObserver.takeRecords(); // свои же правки стилей не обрабатываем повторно
  }
  // '#fff', '#a1b2c3', 'rgb(...)' -> 'rgb(...)'; остальное (var, названия) -> null
  function normColor(v) {
    v = String(v || '').trim();
    let m = v.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
      let h = m[1];
      if (h.length <= 4) h = h.split('').map((x) => x + x).join('');
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return 'rgba(' + n(0) + ',' + n(2) + ',' + n(4) + ',' + (h.length === 8 ? (n(6) / 255).toFixed(3) : 1) + ')';
    }
    return /^rgba?\(/i.test(v) ? v : null;
  }
  function mapColor(v, kind) { const c = normColor(v); return c ? shifted(c, kind) : null; }
  function mapGradient(v) {
    if (!/gradient/.test(v) || /url\(/.test(v)) return null;
    const out = v.replace(/rgba?\([^)]*\)|#[0-9a-f]{3,8}\b/gi, (m) => mapColor(m, 'background-color') || m);
    return out === v ? null : out;
  }
  function ruleDecls(st) {
    let d = '';
    let changed = false;
    // Каждое цветовое свойство правила повторяем с !important: перекрашенное или как было.
    // Иначе наше правило перебило бы более точное правило сайта (например, зелёный кружок «онлайн»).
    const add = (prop, orig, val) => {
      if (!orig) return;
      if (val) changed = true;
      d += prop + ':' + (val || orig) + ' !important;';
    };
    add('background-color', st.backgroundColor, mapColor(st.backgroundColor, 'background-color'));
    add('background-image', st.backgroundImage, mapGradient(st.backgroundImage || ''));
    add('color', st.color, mapColor(st.color, 'color'));
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const v = st.getPropertyValue('border-' + side + '-color');
      add('border-' + side + '-color', v, mapColor(v, 'border-color'));
    }
    add('fill', st.fill, mapColor(st.fill, 'color'));
    add('stroke', st.stroke, mapColor(st.stroke, 'color'));
    for (let i = 0; i < st.length; i++) {
      const p = st[i];
      if (!p.startsWith('--')) continue;
      const kind = /bg|background|surface|fill/i.test(p) ? 'background-color' : /border|line|stroke|divider/i.test(p) ? 'border-color' : /color|text|font/i.test(p) ? 'color' : null;
      if (kind) { const v = mapColor(st.getPropertyValue(p), kind); if (v) { changed = true; d += p + ':' + v + ' !important;'; } }
    }
    return d;
  }
  function cssFromRules(rules, out) {
    for (const r of rules) {
      if (r.media && r.cssRules) {
        const inner = []; cssFromRules(r.cssRules, inner);
        if (inner.length) out.push('@media ' + r.media.mediaText + '{' + inner.join('') + '}');
        continue;
      }
      if (!r.selectorText || !r.style || /#ads-|\.ads-/.test(r.selectorText)) continue;
      const d = ruleDecls(r.style);
      if (d) out.push(r.selectorText + '{' + d + '}');
    }
  }
  let themeRuleCount = -1;
  function countSiteRules() {
    let n = 0;
    for (const sh of document.styleSheets) {
      if (sh.ownerNode && /^ads-/.test(sh.ownerNode.id || '')) continue;
      try { n += sh.cssRules.length; } catch (e) { /* чужой домен */ }
    }
    return n;
  }
  setInterval(() => { if (themeHue != null && countSiteRules() !== themeRuleCount) buildThemeCss(); }, 1500);
  function buildThemeCss() {
    if (themeHue == null) return;
    themeRuleCount = countSiteRules();
    const out = [];
    for (const sh of document.styleSheets) {
      if (sh.ownerNode && /^ads-/.test(sh.ownerNode.id || '')) continue;
      let rules; try { rules = sh.cssRules; } catch (e) { continue; }
      if (rules) cssFromRules(rules, out);
    }
    let el = document.getElementById('ads-theme-css');
    if (!el) { el = document.createElement('style'); el.id = 'ads-theme-css'; }
    // Цвет текста по умолчанию у сайта не задан (чёрный): делаем светлым, фон страницы тёмным.
    out.unshift('html{color:' + shifted('rgb(0,0,0)', 'color') + ' !important;background-color:' + shifted('rgb(255,255,255)', 'background-color') + ' !important}');
    el.textContent = out.join('\n');
    // Наш лист последним, чтобы перекрывать стили сайта.
    if (el.parentNode !== document.documentElement || el.nextSibling) document.documentElement.appendChild(el);
    if (themeObserver) themeObserver.takeRecords();
  }

  // Запасной проход для цветов, заданных прямо в атрибуте style элемента.
  const THEME_PROPS = [['background-color', 'adsBg'], ['background-image', 'adsBi'], ['color', 'adsFg'], ['border-color', 'adsBd'], ['fill', 'adsFi'], ['stroke', 'adsSt']];
  function recheck(el) {
    if (el.closest('#ads-dock, #ads-fx, #ads-aurora') || /^(IMG|VIDEO|CANVAS|IFRAME|image)$/.test(el.tagName)) return;
    for (const [prop, key] of THEME_PROPS) {
      const cur = el.style.getPropertyValue(prop);
      const ours = el.style.getPropertyPriority(prop) === 'important' && key in el.dataset;
      const orig = ours ? el.dataset[key] : cur;
      if (!orig) { if (key in el.dataset && !ours) delete el.dataset[key]; continue; }
      const v = prop === 'background-image' ? mapGradient(orig)
        : mapColor(orig, prop === 'fill' || prop === 'stroke' ? 'color' : prop);
      // Нетронутые цвета тоже с приоритетом, иначе их перебьют наши правила из стилей.
      if (v || !ours) { el.dataset[key] = orig; el.style.setProperty(prop, v || orig, 'important'); }
    }
  }
  function restoreSite() {
    const css = document.getElementById('ads-theme-css');
    if (css) css.remove();
    document.querySelectorAll('[data-ads-bg],[data-ads-bi],[data-ads-fg],[data-ads-bd],[data-ads-fi],[data-ads-st]').forEach((el) => {
      for (const [prop, key] of THEME_PROPS) {
        if (key in el.dataset) { el.style.removeProperty(prop); if (el.dataset[key]) el.style.setProperty(prop, el.dataset[key]); delete el.dataset[key]; }
      }
    });
  }
  // Тема, ползунки и вид читаются разом и применяются один раз: пересборка стилей темы дорогая.
  chrome.storage.local.get(['adsTheme', 'adsTune', 'adsLook']).then((s) => {
    if (s.adsTune) tune = s.adsTune;
    look = { ...LOOK_DEF, ...(s.adsLook || {}) };
    applyTheme(s.adsTheme || 'classic');
  }).catch(() => {});
  let tuneTimer = null;
  chrome.storage.onChanged.addListener((ch) => {
    if ('adsTune' in ch) { tune = ch.adsTune.newValue || {}; clearTimeout(tuneTimer); tuneTimer = setTimeout(() => applyTheme(curTheme), 120); }
    if ('adsTheme' in ch) applyTheme(ch.adsTheme.newValue || 'classic');
  });

  // ===================== Внешний вид: акцент, картинки сайта, шрифт, плотность, подсветка, переходы, наборы =====================
  const LOOK_DEF = { accent: 'theme', art: 'accent', font: 'site', size: 50, density: 'normal', pulse: true, fade: true, bg: 'soft' };
  let look = { ...LOOK_DEF };
  const ACCENTS = { white: '#e4e4e7', grey: '#71717a', red: '#e11d48', orange: '#f97316', gold: '#eab308', green: '#22c55e', blue: '#3b82f6', violet: '#a855f7', pink: '#ec4899' };
  // Шрифты лежат в самом расширении (папка fonts), с кириллицей.
  const FONTS = { site: null, inter: 'Inter', manrope: 'Manrope', montserrat: 'Montserrat', rubik: 'Rubik', onest: 'Onest', golos: 'Golos Text' };
  const FONT_FACES = [["Golos Text","GolosText-cyrillic.woff2","U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],["Golos Text","GolosText-latin.woff2","U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],["Inter","Inter-cyrillic.woff2","U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],["Inter","Inter-latin.woff2","U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],["Manrope","Manrope-cyrillic.woff2","U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],["Manrope","Manrope-latin.woff2","U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],["Montserrat","Montserrat-cyrillic.woff2","U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],["Montserrat","Montserrat-latin.woff2","U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],["Onest","Onest-cyrillic.woff2","U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],["Onest","Onest-latin.woff2","U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"],["Rubik","Rubik-cyrillic.woff2","U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],["Rubik","Rubik-latin.woff2","U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"]];
  function fontFaceCss(fam) {
    return FONT_FACES.filter((f) => f[0] === fam).map((f) => '@font-face{font-family:"' + f[0] + '";font-style:normal;font-weight:400 700;font-display:swap;src:url("' + chrome.runtime.getURL('fonts/' + f[1]) + '") format("woff2");unicode-range:' + f[2] + '}').join('');
  }
  const hexRgb = (hex) => { const c = parseRgb(normColor(hex)); return c || { r: 160, g: 160, b: 170, a: 1 }; };
  const darker = (hex, k) => { const c = hexRgb(hex); return 'rgb(' + [c.r, c.g, c.b].map((v) => Math.round(v * (1 - k))).join(',') + ')'; };
  // Цвет акцента: свой из палитры или цвет темы.
  function lookAccent() { return ACCENTS[look.accent] || null; }
  function applyAccent(root) {
    const acc = lookAccent();
    if (!acc) return;
    const hsl = toHsl(hexRgb(acc));
    accHue = hsl.h; accSat = hsl.s < 0.15 ? 0 : Math.min(1, hsl.s);
    const light = hsl.l > 0.7; // белый: кнопки серые, иначе белый текст не читается
    root.style.setProperty('--ads-accent', acc);
    root.style.setProperty('--ads-accent2', darker(acc, 0.5));
    root.style.setProperty('--ads-btn', light ? 'linear-gradient(135deg,#52525b,#27272a)' : 'linear-gradient(135deg,' + acc + ',' + darker(acc, 0.45) + ')');
  }

  // Картинки и значки сайта (синие человечки, значки вкладок): серые или в цвет акцента.
  function artFilter() {
    if (look.art === 'off' || curTheme === 'classic') return '';
    if (look.art === 'grey') return 'grayscale(1) brightness(1.15)';
    const acc = lookAccent() || (THEMES[curTheme] || {}).accent || '#a1a1aa';
    const hsl = toHsl(hexRgb(acc));
    if (hsl.s < 0.15) return 'grayscale(1) brightness(1.15)';
    // sepia даёт тёплый оттенок около 38°, дальше поворачиваем в цвет акцента
    return 'grayscale(1) sepia(1) hue-rotate(' + Math.round(hsl.h - 38) + 'deg) saturate(' + (2 + hsl.s * 2).toFixed(1) + ') brightness(.95)';
  }
  const artSeen = new WeakSet();
  function scanArt() {
    if (!document.documentElement.classList.contains('ads-art-on')) return;
    const list = document.querySelectorAll('img,[class*="_img"],[class*="icon"],[class*="Icon"],[class*="_ico"]');
    for (const el of list) {
      if (artSeen.has(el)) continue;
      if (el.closest('#ads-dock,#ads-fx,#ads-aurora')) { artSeen.add(el); continue; }
      const rc = el.getBoundingClientRect();
      if (!rc.width) continue; // ещё не показан: проверим позже
      artSeen.add(el);
      if (el.tagName === 'IMG') {
        if (/empty_chat/.test(el.src)) { el.classList.add('ads-art', 'ads-art-big'); continue; }
        if (!/\.svg(\?|$)/i.test(el.src) || rc.width > 36 || rc.height > 36) continue; // фото и аватарки не трогаем
      } else if (rc.width > 36 || rc.height > 36 || !/url\(/.test(getComputedStyle(el).backgroundImage)) continue;
      el.classList.add('ads-art');
    }
  }
  setInterval(scanArt, 1200);

  // Размер текста: пересчитываем размеры шрифтов из стилей сайта.
  function fontSizeCss(k) {
    const out = [];
    const walk = (rules, o) => {
      for (const r of rules) {
        if (r.media && r.cssRules) { const inner = []; walk(r.cssRules, inner); if (inner.length) o.push('@media ' + r.media.mediaText + '{' + inner.join('') + '}'); continue; }
        if (!r.selectorText || !r.style || /#ads-|\.ads-/.test(r.selectorText)) continue;
        const fs = r.style.getPropertyValue('font-size'), lh = r.style.getPropertyValue('line-height');
        let d = '';
        if (/^[\d.]+px$/.test(fs)) d += 'font-size:' + (parseFloat(fs) * k).toFixed(1) + 'px!important;';
        if (/^[\d.]+px$/.test(lh)) d += 'line-height:' + (parseFloat(lh) * k).toFixed(1) + 'px!important;';
        if (d) o.push(r.selectorText + '{' + d + '}');
      }
    };
    for (const sh of document.styleSheets) {
      if (sh.ownerNode && /^ads-/.test(sh.ownerNode.id || '')) continue;
      let rules; try { rules = sh.cssRules; } catch (e) { continue; }
      if (rules) walk(rules, out);
    }
    return out.join('\n');
  }
  let lookSizeRules = -1;
  function applyLook() {
    const root = document.documentElement;
    let st = document.getElementById('ads-look-css');
    if (!st) { st = document.createElement('style'); st.id = 'ads-look-css'; }
    const f = artFilter();
    root.classList.toggle('ads-art-on', !!f);
    let css = '';
    if (f) css += '.ads-art-on .ads-art{filter:' + f + '!important}.ads-art-on .ads-art-big{opacity:.6!important}';
    const fam = FONTS[look.font];
    if (fam) css += fontFaceCss(fam) + 'html body,html body :not(i):not(svg):not(svg *):not([class*="icon"]):not([class*="Icon"]){font-family:"' + fam + '","Segoe UI",system-ui,sans-serif!important}';
    const dz = look.density === 'compact' ? 0.88 : look.density === 'roomy' ? 1.08 : 1;
    if (dz !== 1) css += '[class*="clmn_2_chat_block_item-"],[class*="clmn_1_menu_item-"]{zoom:' + dz + '!important}';
    if (look.pulse) css += '.ads-pulse{animation:adsCardPulse 1.3s ease-in-out 4!important;border-radius:8px}' +
      '@keyframes adsCardPulse{0%,100%{box-shadow:inset 0 0 0 1px transparent}50%{box-shadow:inset 0 0 0 2px var(--ads-accent,#a1a1aa),0 0 18px -4px var(--ads-accent,#a1a1aa)}}';
    if (look.fade) css += '.ads-fadein{animation:adsFadeIn .32s ease-out both!important}@keyframes adsFadeIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}';
    // Фоновая картинка темы под сайтом (только тёмные темы; «Классика» это сайт как есть).
    const bgOp = look.bg === 'off' || curTheme === 'classic' ? 0 : look.bg === 'bright' ? 0.95 : 0.6;
    if (bgOp) {
      const W = 'html body [class*="wchat_wrap"]';
      css += W + '{isolation:isolate!important}' +
        W + '::before{content:""!important;position:fixed!important;inset:0!important;z-index:-1!important;pointer-events:none!important;' +
        'background:url("' + chrome.runtime.getURL('art/bg_' + curTheme + '.webp') + '") center/cover no-repeat!important;opacity:' + bgOp + '!important;animation:adsBgIn 1.2s ease both!important}' +
        '@keyframes adsBgIn{from{opacity:0}}';
    }
    const k = tuneKSize(look.size);
    if (k !== 1) css += fontSizeCss(k);
    lookSizeRules = countSiteRules();
    st.textContent = css;
    if (st.parentNode !== root || st.nextSibling) root.appendChild(st);
  }
  function tuneKSize(v) { v = v == null ? 50 : +v; return Math.round((v <= 50 ? 0.85 + 0.15 * v / 50 : 1 + 0.25 * (v - 50) / 50) * 100) / 100; }
  // Сайт догрузил стили: пересчитать размер текста.
  setInterval(() => { if (tuneKSize(look.size) !== 1 && countSiteRules() !== lookSizeRules) applyLook(); }, 2000);

  // Подсветка карточки, в которой появилось новое сообщение от него.
  const cardSig = new Map(), pulseUntil = new Map();
  let cardsSeeded = false;
  setInterval(() => {
    if (!look.pulse) return;
    const now = Date.now();
    for (const card of document.querySelectorAll('[class*="clmn_2_chat_block_item-"]')) {
      if (!/(^|\s)clmn_2_chat_block_item-[A-Za-z0-9]+/.test(card.className || '')) continue;
      const c = cardInfo(card);
      if (!c.man) continue;
      const textEl = card.querySelector('[class*="chat_block_item_middle_text"]');
      const sig = c.time + '|' + (textEl ? textEl.textContent : '');
      const prev = cardSig.get(c.key);
      cardSig.set(c.key, sig);
      if (cardsSeeded && prev && prev !== sig && c.fromMan) pulseUntil.set(c.key, now + 5300);
      const on = (pulseUntil.get(c.key) || 0) > now;
      if (on !== card.classList.contains('ads-pulse')) card.classList.toggle('ads-pulse', on);
    }
    cardsSeeded = true;
  }, 1000);

  // Плавное появление чата при переходе на другой.
  let lastChatUrl = location.href;
  setInterval(() => {
    if (location.href === lastChatUrl) return;
    lastChatUrl = location.href;
    if (!look.fade) return;
    const col = document.querySelector('[class*="clmn_3"]');
    if (!col) return;
    col.classList.remove('ads-fadein'); void col.offsetWidth; col.classList.add('ads-fadein');
    setTimeout(() => col.classList.remove('ads-fadein'), 450);
  }, 150);

  // Наборы «день» и «ночь»: по кнопке в настройках или сами по времени.
  const PRESET_DEF = {
    day: { tune: { bg: 80, contrast: 60, border: 60, text: 50 }, look: null },
    night: { tune: { bg: 50, contrast: 50, border: 50, text: 50 }, look: null }
  };
  async function presetTick() {
    const s = await chrome.storage.local.get(['adsPresetAuto', 'adsPresets', 'adsPresetAutoLast']);
    const auto = s.adsPresetAuto;
    if (!auto || !auto.on) return;
    const h = new Date().getHours();
    const from = auto.from == null ? 8 : auto.from, to = auto.to == null ? 20 : auto.to;
    const want = (from <= to ? h >= from && h < to : h >= from || h < to) ? 'day' : 'night';
    if (s.adsPresetAutoLast === want) return; // переключаем только при смене дня и ночи, ручной выбор не перебиваем
    const p = (s.adsPresets || {})[want] || PRESET_DEF[want];
    const set = { adsPresetCur: want, adsPresetAutoLast: want, adsTune: p.tune };
    if (p.look) set.adsLook = p.look;
    chrome.storage.local.set(set);
  }
  setInterval(() => presetTick().catch(() => {}), 60000);
  setTimeout(() => presetTick().catch(() => {}), 3000);

  chrome.storage.onChanged.addListener((ch) => {
    if (!('adsLook' in ch)) return;
    look = { ...LOOK_DEF, ...(ch.adsLook.newValue || {}) };
    applyTheme(curTheme); // внутри уже applyLook
    if (fxChoice !== 'none') setTimeout(() => applyEffect(fxChoice), 60); // цвет эффекта под акцент
  });

  // ===================== Команда: кто онлайн и общий чат =====================
  // Видят только те, у кого стоит расширение. С сайта AlphaDate сюда ничего не отправляется.
  const team = { notify: true, on: true, name: '', online: [], msgs: [], lastId: null, lastBeat: 0, lastStatus: '', unread: 0, err: '', busy: false, seenId: null };
  function teamStatus() {
    if (pilot.running) return 'автопилот';
    if (document.hidden) return 'не на вкладке';
    return 'в работе';
  }
  function teamTime(ts) { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function teamEl(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function teamRender() {
    const dock = document.getElementById('ads-dock');
    if (!dock) return;
    const btn = dock.querySelector('.ads-team-btn');
    if (btn) {
      btn.style.display = team.on ? '' : 'none';
      const n = dock.querySelector('.ads-team-n');
      n.textContent = team.online.length ? String(team.online.length) : '';
      btn.classList.toggle('unread', team.unread > 0 && !dock.classList.contains('team'));
    }
    const box = dock.querySelector('.ads-team');
    if (!box) return;
    const who = box.querySelector('.ads-who');
    // Самая новая версия среди онлайн: у кого ниже, тот не обновился.
    const vNum = (v) => String(v || '0').split('.').map((n) => +n || 0).reduce((s, n) => s * 1000 + n, 0);
    const top = Math.max(0, ...team.online.map((p) => vNum(p.v)));
    who.replaceChildren(...(team.online.length ? team.online.map((p) => {
      const c = teamEl('span', 'ads-chip' + (p.me ? ' me' : ''));
      const old = !p.v || vNum(p.v) < top;
      const ver = teamEl('em', old ? 'old' : '', p.v ? 'v' + p.v : 'старая');
      ver.title = old ? 'Версия устарела: расширение не обновилось' : 'Версия расширения';
      c.append(teamEl('i', p.status === 'автопилот' ? 'pilot' : p.status === 'не на вкладке' ? 'away' : ''), teamEl('b', '', p.name + (p.me ? ' (ты)' : '')), teamEl('small', '', p.status), ver);
      return c;
    }) : [teamEl('span', 'ads-empty', team.err ? 'Нет связи: ' + team.err : 'Подключаюсь…')]));
    const log = box.querySelector('.ads-log');
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
    log.replaceChildren(...(team.msgs.length ? team.msgs.map((m) => {
      const r = teamEl('div', 'ads-msg' + (m.me ? ' me' : ''));
      const h = teamEl('div', 'ads-mh');
      h.append(teamEl('b', '', m.name), teamEl('span', '', teamTime(m.ts)));
      r.append(h, teamEl('div', 'ads-mt', m.text));
      return r;
    }) : [teamEl('div', 'ads-empty', 'Сообщений пока нет. Напиши первым.')]));
    if (atBottom || !team.rendered) log.scrollTop = log.scrollHeight;
    team.rendered = true;
    teamNotes();
  }
  // Сообщения команды карточками в колонке Notifications сайта (над списком уведомлений сайта).
  const teamDismissed = new Set();
  chrome.storage.local.get('teamDismissed').then((s) => { (s.teamDismissed || []).forEach((id) => teamDismissed.add(id)); teamNotes(); }).catch(() => {});
  function teamDismiss(ids) {
    ids.forEach((id) => teamDismissed.add(id));
    chrome.storage.local.set({ teamDismissed: [...teamDismissed].slice(-300) });
    teamNotes();
  }
  const NOTES_CSS = `
#ads-team-notes{margin:6px 6px 8px;padding:0;font-family:"Segoe UI",system-ui,sans-serif;color:#ececf1}
#ads-team-notes .ads-nh{display:flex;align-items:center;justify-content:space-between;margin:0 2px 6px;font-size:11px;color:rgba(255,255,255,.45);text-transform:uppercase;letter-spacing:.06em}
#ads-team-notes .ads-nh button{margin:0;padding:0;border:0;background:none;color:rgba(255,255,255,.45);font:600 11px "Segoe UI",system-ui,sans-serif;cursor:pointer;text-transform:none;letter-spacing:0}
#ads-team-notes .ads-nh button:hover{color:#fff}
#ads-team-notes .ads-nl{display:flex;flex-direction:column;gap:6px;max-height:42vh;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent}
#ads-team-notes .ads-note{position:relative;display:flex;gap:9px;padding:9px 26px 9px 10px;border-radius:10px;cursor:pointer;background:rgba(255,255,255,.05);box-shadow:inset 3px 0 0 var(--ads-accent,#a1a1aa),inset 0 0 0 1px rgba(255,255,255,.06);animation:adsNoteIn .35s ease-out both;transition:background .15s}
#ads-team-notes .ads-note:hover{background:rgba(255,255,255,.09)}
#ads-team-notes .ads-av{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--ads-btn,#3f3f46);color:#fff;font:700 12px/1 "Segoe UI",system-ui,sans-serif}
#ads-team-notes .ads-nb{min-width:0;flex:1}
#ads-team-notes .ads-nt{display:flex;align-items:baseline;gap:6px;font-size:11px;color:rgba(255,255,255,.45)}
#ads-team-notes .ads-nt b{color:#fff;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px}
#ads-team-notes .ads-nx{margin-top:2px;font-size:12.5px;line-height:1.35;color:#e4e4e7;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
#ads-team-notes .ads-close{position:absolute;right:5px;top:5px;width:18px;height:18px;margin:0;padding:0;border:0;border-radius:5px;background:none;color:rgba(255,255,255,.4);font:16px/18px "Segoe UI",system-ui,sans-serif;cursor:pointer}
#ads-team-notes .ads-close:hover{background:rgba(255,255,255,.1);color:#fff}
@keyframes adsNoteIn{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}`;
  function teamNotes() {
    const block = document.querySelector('[class*="clmn_4_block-"]');
    let box = document.getElementById('ads-team-notes');
    const list = team.on ? team.msgs.filter((m) => !m.me && !teamDismissed.has(m.id) && Date.now() - m.ts < 12 * 3600e3).slice(-15).reverse() : [];
    if (!block || !list.length) { if (box) box.remove(); return; }
    if (!document.getElementById('ads-team-notes-css')) {
      const st = document.createElement('style');
      st.id = 'ads-team-notes-css';
      st.textContent = importantCss(NOTES_CSS.replace(/@keyframes[\s\S]*$/, '')) + NOTES_CSS.match(/@keyframes[\s\S]*$/)[0];
      document.head.appendChild(st);
    }
    if (!box) {
      box = document.createElement('div');
      box.id = 'ads-team-notes';
      box.className = 'notranslate';
      box.setAttribute('translate', 'no');
      box.addEventListener('click', (e) => {
        const x = e.target.closest('.ads-close');
        if (x) { e.stopPropagation(); teamDismiss([x.closest('.ads-note').dataset.id]); return; }
        if (e.target.closest('.ads-hideall')) { e.stopPropagation(); teamDismiss([...box.querySelectorAll('.ads-note')].map((n) => n.dataset.id)); return; }
        if (e.target.closest('.ads-note')) { // открыть чат команды на панели
          const dock = document.getElementById('ads-dock');
          if (dock && !dock.classList.contains('team')) { const b = dock.querySelector('.ads-team-btn'); if (b) b.click(); }
        }
      });
    }
    const listEl = block.querySelector('[class*="clmn_4_block_list"]');
    if (box.parentElement !== block || box.nextSibling !== listEl) block.insertBefore(box, listEl || null);
    const sig = list.map((m) => m.id).join(',');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    const head = teamEl('div', 'ads-nh');
    const hide = teamEl('button', 'ads-hideall', 'Скрыть все'); hide.type = 'button';
    head.append(teamEl('span', '', 'Команда'), hide);
    const wrap = teamEl('div', 'ads-nl');
    for (const m of list) {
      const n = teamEl('div', 'ads-note');
      n.dataset.id = m.id;
      n.title = 'Открыть чат команды';
      const body = teamEl('div', 'ads-nb');
      const top = teamEl('div', 'ads-nt');
      top.append(teamEl('b', '', m.name), teamEl('span', '', teamTime(m.ts)));
      body.append(top, teamEl('div', 'ads-nx', m.text));
      const x = teamEl('button', 'ads-close', '×'); x.type = 'button'; x.title = 'Скрыть';
      n.append(teamEl('span', 'ads-av', (m.name || '?').trim().charAt(0).toUpperCase()), body, x);
      wrap.append(n);
    }
    box.replaceChildren(head, wrap);
  }
  setInterval(() => { if (team.msgs.length) teamNotes(); }, 1500); // сайт перерисовал колонку: вернуть блок на место

  async function teamTick() {
    if (!team.on || !document.getElementById('ads-dock') || team.busy) return;
    team.busy = true;
    try {
      const status = teamStatus();
      const beat = Date.now() - team.lastBeat > 30000 || status !== team.lastStatus;
      const r = await chrome.runtime.sendMessage({ type: 'TEAM_SYNC', since: team.lastId, beat: beat ? { name: team.name, status } : null });
      if (!r || !r.ok) throw new Error((r && r.error) || 'нет ответа');
      if (beat) { team.lastBeat = Date.now(); team.lastStatus = status; }
      team.err = '';
      team.online = r.online || [];
      if (r.msgs && r.msgs.length) {
        const fresh = r.msgs.filter((m) => !team.msgs.some((x) => x.id === m.id));
        team.msgs = team.msgs.concat(fresh).slice(-80);
        team.lastId = team.msgs[team.msgs.length - 1].id;
        const dock = document.getElementById('ads-dock');
        const open = dock && dock.classList.contains('team') && !dock.classList.contains('min');
        const others = fresh.filter((m) => !m.me);
        if (team.seenId != null && !open) team.unread += others.length;
        if (team.seenId != null && others.length && team.notify) chrome.runtime.sendMessage({ type: 'TEAM_NOTIFY', msgs: others }).catch(() => {});
        team.seenId = team.lastId;
      } else if (team.seenId == null) team.seenId = '';
    } catch (e) {
      team.err = String(e.message || e).slice(0, 60);
    } finally { team.busy = false; }
    teamRender();
  }
  async function teamSend(input) {
    const text = input.value.trim();
    if (!text) return;
    input.disabled = true;
    try {
      const r = await chrome.runtime.sendMessage({ type: 'TEAM_SEND', name: team.name, text });
      if (!r || !r.ok) throw new Error((r && r.error) || 'не отправилось');
      input.value = '';
      await teamTick();
    } catch (e) {
      input.placeholder = 'Ошибка: ' + String(e.message || e).slice(0, 40);
    } finally { input.disabled = false; input.focus(); }
  }
  // Кнопка в заголовке панели и окно команды.
  function teamMount(dock) {
    const box = document.createElement('div');
    box.className = 'ads-team';
    box.innerHTML = '<div class="ads-who"></div><div class="ads-log"></div>' +
      '<div class="ads-send"><input type="text" maxlength="500" placeholder="Написать команде…" spellcheck="false">' +
      '<button type="button" class="ads-ib" title="Отправить">' + ICONS.send + '</button></div>';
    dock.insertBefore(box, dock.querySelector('.ads-settings'));
    const input = box.querySelector('input');
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') teamSend(input); });
    box.querySelector('.ads-send .ads-ib').addEventListener('click', () => teamSend(input));
    dock.querySelector('.ads-team-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (dock.classList.contains('min')) { dock.classList.remove('min'); chrome.storage.local.set({ dockMin: false }); }
      dock.classList.remove('set');
      const open = dock.classList.toggle('team');
      if (open) { team.unread = 0; team.rendered = false; setTimeout(() => input.focus(), 50); }
      teamRender();
      const p = dock.getBoundingClientRect();
      if (p.top < 4 || p.bottom > window.innerHeight - 4) placeDock(dock, p.left, p.top);
    });
    teamRender();
  }
  chrome.storage.local.get(['teamOn', 'teamName', 'teamNotify']).then((s) => {
    team.on = s.teamOn !== false;
    team.notify = s.teamNotify !== false;
    team.name = s.teamName || ('Оператор ' + (100 + Math.floor(Math.random() * 900)));
    if (!s.teamName) chrome.storage.local.set({ teamName: team.name });
    teamTick();
  }).catch(() => {});
  chrome.storage.onChanged.addListener((ch) => {
    if ('teamNotify' in ch) team.notify = ch.teamNotify.newValue !== false;
    if ('teamName' in ch) { team.name = ch.teamName.newValue || team.name; team.lastBeat = 0; }
    if ('teamOn' in ch) {
      team.on = ch.teamOn.newValue !== false;
      if (!team.on) { chrome.runtime.sendMessage({ type: 'TEAM_LEAVE' }).catch(() => {}); team.online = []; const d = document.getElementById('ads-dock'); if (d) d.classList.remove('team'); }
      else team.lastBeat = 0;
      teamRender();
    }
  });
  setInterval(teamTick, 5000);
  document.addEventListener('visibilitychange', () => { team.lastBeat = 0; });

  // ===================== Эффекты поверх сайта (не мешают кликам) =====================
  // Частицы на трёх планах глубины, со свечением из заранее нарисованных спрайтов, движение по времени.
  // Без видеокарты (аппаратное ускорение Chrome выключено) холст на весь экран очень дорогой:
  // рисуем эффекты реже и с меньшим числом частиц, чтобы сайт не тормозил.
  const FX_SLOW = (() => { try { const c = document.createElement('canvas'); return !(c.getContext('webgl') || c.getContext('experimental-webgl')); } catch (e) { return true; } })();
  const FX_STEP = FX_SLOW ? 66 : 0; // мс между кадрами эффекта: ~15 кадров без видеокарты, без ограничения с ней
  // Без видеокарты: пока листаешь или переключаешь чат, эффект замирает, чтобы прокрутка шла плавно.
  let fxPauseUntil = 0;
  if (FX_SLOW) {
    const pause = (ms) => { fxPauseUntil = performance.now() + ms; };
    document.addEventListener('scroll', () => pause(700), { capture: true, passive: true });
    document.addEventListener('wheel', () => pause(700), { capture: true, passive: true });
    document.addEventListener('touchmove', () => pause(700), { capture: true, passive: true });
    let href = location.href;
    setInterval(() => { if (location.href !== href) { href = location.href; pause(1200); } }, 200);
    document.documentElement.classList.add('ads-fx-slow');
  }
  let fxChoice = 'none', fxName = 'none', fxRaf = 0, fxParts = [], fxCanvas = null, fxCtx = null, fxAurora = null, fxSprites = null, fxLast = 0, fxT = 0;
  function fxAccent() { return getComputedStyle(document.documentElement).getPropertyValue('--ads-accent').trim() || '#a855f7'; }
  function fxRgb(hex) {
    const n = normColor(hex) || 'rgb(168,85,247)';
    const m = n.match(/\d+(\.\d+)?/g).map(Number);
    return { r: m[0], g: m[1], b: m[2] };
  }
  const rgba = (c, a) => 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')';
  const mix = (c, d, k) => ({ r: Math.round(c.r + (d.r - c.r) * k), g: Math.round(c.g + (d.g - c.g) * k), b: Math.round(c.b + (d.b - c.b) * k) });
  const WHITE = { r: 255, g: 255, b: 255 }, BLACK = { r: 0, g: 0, b: 0 };

  function ensureFxCss() {
    if (document.getElementById('ads-fx-css')) return;
    const css = document.createElement('style');
    css.id = 'ads-fx-css';
    css.textContent = `
#ads-fx{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483640;
  -webkit-mask-image:radial-gradient(ellipse 55% 50% at 55% 52%,rgba(0,0,0,.28) 0%,rgba(0,0,0,.55) 50%,#000 85%);
          mask-image:radial-gradient(ellipse 55% 50% at 55% 52%,rgba(0,0,0,.28) 0%,rgba(0,0,0,.55) 50%,#000 85%)}
#ads-aurora{position:fixed;inset:0;pointer-events:none;z-index:2147483639;overflow:hidden;mix-blend-mode:screen;opacity:.6}
#ads-aurora i{position:absolute;border-radius:50%;will-change:transform}
#ads-aurora i:nth-child(1){width:65vmax;height:65vmax;left:-20vmax;top:-25vmax;filter:blur(80px);opacity:.42;
  background:radial-gradient(circle,var(--ads-accent,#a855f7) 0%,transparent 62%);animation:adsA1 28s ease-in-out infinite alternate}
#ads-aurora i:nth-child(2){width:55vmax;height:55vmax;right:-22vmax;top:-12vmax;filter:blur(80px);opacity:.28;
  background:radial-gradient(circle,var(--ads-accent2,#22d3ee) 0%,transparent 62%);animation:adsA2 34s ease-in-out infinite alternate}
#ads-aurora i:nth-child(3){width:60vmax;height:60vmax;left:18vw;bottom:-38vmax;filter:blur(90px);opacity:.32;
  background:radial-gradient(circle,var(--ads-accent,#d946ef) 0%,transparent 62%);animation:adsA3 40s ease-in-out infinite alternate}
#ads-aurora i:nth-child(4){width:150vw;height:26vh;left:-25vw;top:6vh;filter:blur(55px);opacity:.22;border-radius:50%;
  background:linear-gradient(90deg,transparent 5%,var(--ads-accent,#a855f7) 30%,var(--ads-accent2,#2dd4bf) 55%,var(--ads-accent,#a78bfa) 75%,transparent 95%);
  transform:rotate(-7deg);animation:adsA4 22s ease-in-out infinite alternate}
@keyframes adsA1{to{transform:translate(28vw,18vh) scale(1.25)}}
@keyframes adsA2{to{transform:translate(-24vw,28vh) scale(.85)}}
@keyframes adsA3{to{transform:translate(16vw,-24vh) scale(1.18)}}
@keyframes adsA4{0%{transform:rotate(-7deg) translateY(0) scaleX(1)}50%{transform:rotate(-2deg) translateY(5vh) scaleX(1.12)}100%{transform:rotate(5deg) translateY(2vh) scaleX(.95)}}
html.ads-noeffects #ads-fx,html.ads-noeffects #ads-aurora{display:none!important}
html.ads-fx-slow #ads-aurora i{animation:none!important}
`;
    document.head.appendChild(css);
  }

  // ---------- Иконки ----------
  const SKULL_D = 'M12 2C7.03 2 3 5.8 3 10.5c0 2.7 1.3 5.05 3.35 6.6V20a1 1 0 0 0 1 1h1.4v-2h1.5v2h3.5v-2h1.5v2h1.4a1 1 0 0 0 1-1v-2.9C19.7 15.55 21 13.2 21 10.5 21 5.8 16.97 2 12 2ZM6.3 11a2.3 2.3 0 1 0 4.6 0 2.3 2.3 0 1 0-4.6 0ZM13.1 11a2.3 2.3 0 1 0 4.6 0 2.3 2.3 0 1 0-4.6 0ZM12 13.6l-1.2 2.2h2.4Z';
  const GLYPHS = {
    skull: '<svg viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" d="' + SKULL_D + '"/></svg>',
    spark: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1.5l2.6 7.9 7.9 2.6-7.9 2.6L12 22.5l-2.6-7.9L1.5 12l7.9-2.6z"/></svg>',
    gem: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6.5 3.5h11l4 5.5L12 20.5 2.5 9z"/><path d="M2.5 9h19M12 20.5L8.5 9l3.5-5.5L15.5 9z"/></svg>'
  };
  const ICONS = {
    team: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 19.5c.6-3.3 3-5.2 6-5.2s5.4 1.9 6 5.2"/><path d="M15.5 5.2a3 3 0 0 1 0 5.6M18 14.6c1.7.7 2.8 2.4 3.1 4.9"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4l17.4-7.5c.9-.4.9-1.5 0-1.9L3.4 3.6c-.8-.3-1.5.4-1.3 1.2L4 11l8 1-8 1-1.9 6.2c-.2.8.5 1.5 1.3 1.2z"/></svg>',
    spark: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M11 2.5l1.9 5.6 5.6 1.9-5.6 1.9L11 17.5l-1.9-5.6L3.5 10l5.6-1.9z"/><path d="M18.5 14l.85 2.15L21.5 17l-2.15.85L18.5 20l-.85-2.15L15.5 17l2.15-.85z" opacity=".75"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M7 4.6v14.8c0 .8.9 1.3 1.6.9l12-7.4c.6-.4.6-1.4 0-1.8l-12-7.4C7.9 3.3 7 3.8 7 4.6z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.2" height="16" rx="1.2"/><rect x="13.8" y="4" width="4.2" height="16" rx="1.2"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'
  };

  // ---------- Спрайты (рисуются один раз на тему) ----------
  function sprite(size, draw) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    return c;
  }
  function glowDot(color, core, size) {
    return sprite(size, (g, s) => {
      const h = s / 2, gr = g.createRadialGradient(h, h, 0, h, h, h);
      gr.addColorStop(0, rgba(WHITE, core));
      gr.addColorStop(0.12, rgba(WHITE, core * 0.9));
      gr.addColorStop(0.28, rgba(mix(color, WHITE, 0.5), core * 0.6));
      gr.addColorStop(0.6, rgba(color, 0.16));
      gr.addColorStop(1, rgba(color, 0));
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
    });
  }
  function heartPath(g, x, y, s) {
    g.beginPath();
    g.moveTo(x, y + s * 0.28);
    g.bezierCurveTo(x, y + s * 0.02, x - s * 0.5, y - s * 0.02, x - s * 0.5, y + s * 0.3);
    g.bezierCurveTo(x - s * 0.5, y + s * 0.58, x - s * 0.08, y + s * 0.74, x, y + s * 0.92);
    g.bezierCurveTo(x + s * 0.08, y + s * 0.74, x + s * 0.5, y + s * 0.58, x + s * 0.5, y + s * 0.3);
    g.bezierCurveTo(x + s * 0.5, y - s * 0.02, x, y + s * 0.02, x, y + s * 0.28);
    g.closePath();
  }
  function buildSprites(name) {
    const acc = fxRgb(fxAccent());
    if (name === 'snow') return {
      sharp: glowDot({ r: 220, g: 235, b: 255 }, 1, 32),
      soft: sprite(64, (g, s) => { const h = s / 2, gr = g.createRadialGradient(h, h, 0, h, h, h); gr.addColorStop(0, 'rgba(255,255,255,.55)'); gr.addColorStop(0.5, 'rgba(225,235,255,.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s); })
    };
    if (name === 'hearts') {
      const mk = (blur) => sprite(96, (g, s) => {
        const sz = s * 0.5, x = s / 2, y = s / 2 - sz * 0.46;
        g.shadowColor = rgba(acc, 0.9); g.shadowBlur = blur;
        const gr = g.createLinearGradient(0, y, 0, y + sz);
        gr.addColorStop(0, rgba(mix(acc, WHITE, 0.45), 1));
        gr.addColorStop(0.55, rgba(acc, 1));
        gr.addColorStop(1, rgba(mix(acc, BLACK, 0.35), 1));
        g.fillStyle = gr; heartPath(g, x, y, sz); g.fill();
        g.shadowBlur = 0;
        g.fillStyle = 'rgba(255,255,255,.55)';
        g.beginPath(); g.ellipse(x - sz * 0.22, y + sz * 0.27, sz * 0.09, sz * 0.05, -0.6, 0, 6.283); g.fill();
      });
      return { sharp: mk(14), soft: sprite(96, (g, s) => { g.filter = 'blur(5px)'; g.drawImage(mk(0), 0, 0); }) };
    }
    if (name === 'sparkles') {
      const mk = (c) => sprite(96, (g, s) => {
        const h = s / 2;
        const glow = g.createRadialGradient(h, h, 0, h, h, h * 0.45);
        glow.addColorStop(0, 'rgba(255,255,255,1)'); glow.addColorStop(0.25, rgba(c, 0.7)); glow.addColorStop(1, rgba(c, 0));
        g.fillStyle = glow; g.fillRect(0, 0, s, s);
        g.globalCompositeOperation = 'lighter';
        for (const [len, w, rot] of [[h, 1.6, 0], [h, 1.6, Math.PI / 2], [h * 0.55, 1, Math.PI / 4], [h * 0.55, 1, -Math.PI / 4]]) {
          g.save(); g.translate(h, h); g.rotate(rot);
          const lg = g.createLinearGradient(-len, 0, len, 0);
          lg.addColorStop(0, rgba(c, 0)); lg.addColorStop(0.5, 'rgba(255,255,255,.95)'); lg.addColorStop(1, rgba(c, 0));
          g.fillStyle = lg; g.fillRect(-len, -w / 2, len * 2, w);
          g.restore();
        }
      });
      return { gold: mk({ r: 255, g: 205, b: 110 }), acc: mk(mix(acc, WHITE, 0.25)) };
    }
    if (name === 'bubbles') return {
      sharp: sprite(96, (g, s) => {
        const h = s / 2, r = h - 3;
        const body = g.createRadialGradient(h, h, r * 0.55, h, h, r);
        body.addColorStop(0, rgba(acc, 0.02)); body.addColorStop(0.8, rgba(mix(acc, WHITE, 0.3), 0.16)); body.addColorStop(1, rgba(mix(acc, WHITE, 0.6), 0.55));
        g.fillStyle = body; g.beginPath(); g.arc(h, h, r, 0, 6.283); g.fill();
        g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = 1.2; g.beginPath(); g.arc(h, h, r - 0.6, 0, 6.283); g.stroke();
        const spec = g.createRadialGradient(h - r * 0.42, h - r * 0.42, 0, h - r * 0.42, h - r * 0.42, r * 0.32);
        spec.addColorStop(0, 'rgba(255,255,255,.95)'); spec.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = spec; g.beginPath(); g.arc(h - r * 0.42, h - r * 0.42, r * 0.32, 0, 6.283); g.fill();
        g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2; g.beginPath(); g.arc(h, h, r * 0.72, 0.15 * Math.PI, 0.42 * Math.PI); g.stroke();
      })
    };
    if (name === 'skulls') {
      const P = new Path2D(SKULL_D);
      const mk = (blur) => sprite(128, (g, s) => {
        const k = s / 24 * 0.6, o = (s - 24 * k) / 2;
        g.translate(o, o); g.scale(k, k);
        g.shadowColor = rgba(acc, 0.9); g.shadowBlur = blur;
        const gr = g.createLinearGradient(0, 2, 0, 21);
        gr.addColorStop(0, '#fbf8f1'); gr.addColorStop(0.55, '#d9d3c7'); gr.addColorStop(1, '#8a8276');
        g.fillStyle = gr; g.fill(P, 'evenodd');
        g.shadowBlur = 0;
        for (const ex of [8.6, 15.4]) { // светящиеся глаза
          const eg = g.createRadialGradient(ex, 11, 0, ex, 11, 2.3);
          eg.addColorStop(0, rgba(mix(acc, WHITE, 0.35), 1)); eg.addColorStop(0.45, rgba(acc, 0.85)); eg.addColorStop(1, rgba(acc, 0));
          g.fillStyle = eg; g.beginPath(); g.arc(ex, 11, 2.3, 0, 6.283); g.fill();
        }
      });
      return {
        skull: mk(22),
        soft: sprite(128, (g) => { g.filter = 'blur(4px)'; g.drawImage(mk(0), 0, 0); }),
        ember: glowDot(mix({ r: 255, g: 120, b: 50 }, acc, 0.35), 1, 32)
      };
    }
    if (name === 'fireflies') {
      const fly = (col) => sprite(64, (g, s) => {
        const h = s / 2, gr = g.createRadialGradient(h, h, 0, h, h, h);
        gr.addColorStop(0, 'rgba(255,255,240,1)');
        gr.addColorStop(0.08, rgba(col, 1));
        gr.addColorStop(0.25, rgba(col, 0.5));
        gr.addColorStop(0.55, rgba(col, 0.12));
        gr.addColorStop(1, rgba(col, 0));
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
      });
      return { warm: fly({ r: 255, g: 190, b: 60 }), acc: fly(mix(acc, WHITE, 0.15)) };
    }
    return null;
  }

  // ---------- Частицы ----------
  const rnd = (a, b) => a + Math.random() * (b - a);
  function newPart(kind, initial) {
    const W = innerWidth, H = innerHeight, z = rnd(0.25, 1);
    const p = { z, x: rnd(-20, W + 20), ph: rnd(0, 6.283), age: 0 };
    if (kind === 'snow') { p.y = initial ? rnd(-20, H) : rnd(-60, -10); p.size = 6 + z * 14; p.vy = 0.35 + z * 0.95; }
    else if (kind === 'hearts') { p.y = initial ? rnd(H * 0.2, H + 40) : H + rnd(20, 80); p.size = 22 + z * 40; p.vy = -(0.25 + z * 0.55); }
    else if (kind === 'bubbles') { p.y = initial ? rnd(H * 0.1, H + 40) : H + rnd(20, 80); p.size = 16 + z * 42; p.vy = -(0.3 + z * 0.7); }
    else if (kind === 'skulls') {
      p.ember = Math.random() < 0.74;
      p.y = initial ? rnd(H * 0.1, H + 40) : H + rnd(20, 90);
      if (p.ember) { p.size = 8 + z * 16; p.vy = -(0.45 + z * 0.9); p.flick = rnd(0.05, 0.12); }
      else { p.size = 34 + z * 50; p.vy = -(0.18 + z * 0.35); p.rot = rnd(-0.3, 0.3); }
    }
    else if (kind === 'sparkles') { p.y = rnd(0, H); p.life = rnd(70, 160); p.size = 26 + z * 50; p.rot = rnd(0, 1.57); p.gold = Math.random() < 0.6; }
    else if (kind === 'fireflies') { p.y = rnd(0, H); p.vx = rnd(-0.3, 0.3); p.vy = rnd(-0.3, 0.3); p.size = 26 + z * 44; p.warm = Math.random() < 0.55; p.sp = rnd(0.02, 0.05); }
    return p;
  }
  function fxCount(kind) {
    const area = innerWidth * innerHeight;
    const per = { skulls: 30000, snow: 11000, hearts: 52000, bubbles: 60000, sparkles: 38000, fireflies: 42000 }[kind] || 50000;
    const n = Math.max(10, Math.min(kind === 'snow' ? 140 : 45, Math.round(area / per)));
    return FX_SLOW ? Math.max(8, Math.round(n * 0.5)) : n;
  }
  function fxFrame(now) {
    fxRaf = requestAnimationFrame(fxFrame);
    if (document.hidden || !fxCtx || !fxSprites) { fxLast = now; return; }
    if (FX_STEP && fxLast && now - fxLast < FX_STEP) return;
    if (now < fxPauseUntil) { fxLast = now; return; } // холст не трогаем: браузеру нечего перерисовывать
    const dt = Math.min(FX_STEP ? 5 : 3, (now - (fxLast || now)) / 16.67) || 1;
    fxLast = now; fxT += dt;
    const c = fxCtx, W = innerWidth, H = innerHeight, S = fxSprites;
    c.clearRect(0, 0, W, H);
    const wind = Math.sin(fxT * 0.004) * 0.45 + Math.sin(fxT * 0.0011) * 0.3;
    c.globalCompositeOperation = fxName === 'hearts' ? 'source-over' : 'lighter';
    for (let i = 0; i < fxParts.length; i++) {
      const p = fxParts[i];
      p.age += dt;
      let alpha = 1, img, sz = p.size, rot = 0;
      if (fxName === 'snow') {
        p.y += p.vy * dt;
        p.x += (wind * (0.4 + p.z) + Math.sin(fxT * 0.02 + p.ph) * 0.35 * p.z) * dt;
        if (p.y > H + 20) { fxParts[i] = newPart('snow'); continue; }
        if (p.x > W + 30) p.x = -30; else if (p.x < -30) p.x = W + 30;
        img = p.z < 0.5 ? S.soft : S.sharp;
        if (p.z < 0.5) sz *= 1.8;
        alpha = (0.45 + 0.55 * p.z) * Math.min(1, p.age / 40);
      } else if (fxName === 'hearts' || fxName === 'bubbles') {
        p.y += p.vy * dt;
        p.x += Math.sin(fxT * 0.018 + p.ph) * 0.45 * dt * (0.5 + p.z);
        if (p.y < -60) { fxParts[i] = newPart(fxName); continue; }
        const fromBottom = (H - p.y) / H;
        alpha = Math.min(1, Math.max(0, (H + 40 - p.y) / (H * 0.18))) * Math.min(1, Math.max(0, p.y / (H * 0.35)));
        if (fxName === 'hearts') {
          img = p.z < 0.45 ? S.soft : S.sharp;
          rot = Math.sin(fxT * 0.02 + p.ph) * 0.28;
          sz *= 1 + Math.sin(fxT * 0.08 + p.ph) * 0.05;
          alpha *= 0.5 + 0.5 * p.z;
        } else {
          img = S.sharp;
          sz *= 1 + Math.sin(fxT * 0.06 + p.ph) * 0.03;
          alpha *= (0.45 + 0.5 * p.z) * (fromBottom > 0.85 ? Math.max(0, (1 - fromBottom) / 0.15) : 1);
        }
      } else if (fxName === 'skulls') {
        p.y += p.vy * dt;
        p.x += (Math.sin(fxT * 0.012 + p.ph) * (p.ember ? 0.6 : 0.3) + wind * 0.3) * dt;
        if (p.y < -90) { fxParts[i] = newPart('skulls'); continue; }
        alpha = Math.min(1, Math.max(0, (H + 40 - p.y) / (H * 0.18))) * Math.min(1, Math.max(0, p.y / (H * 0.35)));
        if (p.ember) {
          img = S.ember;
          alpha *= (0.55 + 0.45 * Math.sin(fxT * p.flick + p.ph)) * (0.5 + 0.5 * p.z);
        } else {
          img = p.z < 0.5 ? S.soft : S.skull;
          rot = p.rot + Math.sin(fxT * 0.01 + p.ph) * 0.18;
          alpha *= 0.45 + 0.5 * p.z;
        }
        c.globalCompositeOperation = p.ember ? 'lighter' : 'source-over';
      } else if (fxName === 'sparkles') {
        const k = p.age / p.life;
        if (k >= 1) { fxParts[i] = newPart('sparkles'); continue; }
        p.y -= 0.12 * dt * p.z;
        alpha = Math.sin(Math.PI * k) * (0.6 + 0.4 * p.z);
        sz *= 0.6 + 0.6 * Math.sin(Math.PI * k);
        rot = p.rot + k * 0.6;
        img = p.gold ? S.gold : S.acc;
      } else if (fxName === 'fireflies') {
        p.vx += rnd(-0.03, 0.03) * dt; p.vy += rnd(-0.03, 0.03) * dt;
        p.vx *= 0.985; p.vy *= 0.985;
        p.x += p.vx * dt * (0.6 + p.z); p.y += p.vy * dt * (0.6 + p.z);
        if (p.x < -30) p.x = W + 30; else if (p.x > W + 30) p.x = -30;
        if (p.y < -30) p.y = H + 30; else if (p.y > H + 30) p.y = -30;
        const pulse = 0.5 + 0.5 * Math.sin(fxT * p.sp + p.ph);
        alpha = (0.35 + 0.65 * pulse) * (0.65 + 0.35 * p.z) * Math.min(1, p.age / 60);
        img = p.warm ? S.warm : S.acc;
        sz *= 0.85 + 0.3 * pulse;
      }
      if (!img || alpha <= 0.01) continue;
      c.globalAlpha = Math.min(1, alpha);
      if (rot) {
        c.save(); c.translate(p.x, p.y); c.rotate(rot);
        c.drawImage(img, -sz / 2, -sz / 2, sz, sz);
        c.restore();
      } else c.drawImage(img, p.x - sz / 2, p.y - sz / 2, sz, sz);
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
  }
  function stopFx() {
    cancelAnimationFrame(fxRaf); fxRaf = 0; fxParts = []; fxSprites = null;
    if (fxCanvas) { fxCanvas.remove(); fxCanvas = null; fxCtx = null; }
    if (fxAurora) { fxAurora.remove(); fxAurora = null; }
    const d = document.getElementById('ads-dock'); if (d) d.classList.remove('fx-glow');
  }
  function sizeFx() {
    if (!fxCanvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    fxCanvas.width = innerWidth * dpr; fxCanvas.height = innerHeight * dpr;
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // При изменении размера окна подстраиваем число частиц.
    if (fxName !== 'none' && fxName !== 'aurora') {
      const n = fxCount(fxName);
      while (fxParts.length < n) fxParts.push(newPart(fxName, true));
      fxParts.length = Math.min(fxParts.length, n);
    }
  }
  window.addEventListener('resize', sizeFx);
  function applyEffect(name) {
    stopFx();
    if (name === 'bubbles') name = 'auto'; // убран в v2
    fxChoice = name || 'none';
    if (name === 'auto') name = (THEMES[curTheme] || THEMES.classic).fx;
    fxName = ['skulls', 'snow', 'hearts', 'sparkles', 'fireflies', 'aurora'].includes(name) ? name : 'none';
    if (fxName === 'none' || !document.body) return;
    ensureFxCss();
    const d = document.getElementById('ads-dock'); if (d) d.classList.add('fx-glow');
    if (fxName === 'aurora') {
      fxAurora = document.createElement('div'); fxAurora.id = 'ads-aurora';
      fxAurora.innerHTML = '<i></i><i></i><i></i><i></i>';
      document.body.appendChild(fxAurora);
      return;
    }
    fxSprites = buildSprites(fxName);
    fxCanvas = document.createElement('canvas'); fxCanvas.id = 'ads-fx';
    fxCtx = fxCanvas.getContext('2d');
    document.body.appendChild(fxCanvas);
    sizeFx();
    fxParts.sort((a, b) => a.z - b.z); // дальние рисуем первыми
    fxLast = 0;
    fxRaf = requestAnimationFrame(fxFrame);
  }
  async function approvalWithCleanShot(msg) {
    document.documentElement.classList.add('ads-noeffects');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try { return await chrome.runtime.sendMessage(msg); }
    finally { document.documentElement.classList.remove('ads-noeffects'); }
  }
  chrome.storage.local.get('adsEffect').then((s) => applyEffect(s.adsEffect || 'none')).catch(() => {});
  chrome.storage.onChanged.addListener((ch) => {
    if ('adsEffect' in ch) applyEffect(ch.adsEffect.newValue || 'none');
    else if ('adsTheme' in ch && fxChoice !== 'none') setTimeout(() => applyEffect(fxChoice), 60); // цвета эффекта под новую тему
  });


  // ===================== Панель расширения =====================
  // Своя панель: перетаскивается за заголовок, место и «свёрнуто» запоминаются.
  // Все правила панели с !important: стили сайта и перекраска темы её не трогают.
  function importantCss(s) {
    return s.replace(/([{;]\s*)([a-z-]+\s*:[^;{}]+?)(\s*)(?=[;}])/gi, (m, a, d, w) => (/!important/.test(d) ? m : a + d + ' !important' + w));
  }
  const DOCK_CSS = `
#ads-dock{position:fixed;z-index:2147483646;width:min(268px,calc(100vw - 16px));margin:0;padding:0;
  background:linear-gradient(160deg,var(--ads-bg1,#1c1e2a) 0%,var(--ads-bg2,#11121a) 100%);
  border:0;border-radius:18px;color:#ececf1;font:13px/1.35 "Segoe UI",system-ui,-apple-system,sans-serif;text-align:left;
  box-shadow:0 22px 60px -12px rgba(0,0,0,.8),0 0 42px -16px var(--ads-accent,#7c83ff);
  overflow:hidden;user-select:none;isolation:isolate;letter-spacing:normal;text-transform:none;text-shadow:none;filter:none}
#ads-dock *{box-sizing:border-box;text-shadow:none;letter-spacing:normal}
#ads-dock::before{content:"";position:absolute;inset:0;border-radius:18px;padding:1px;pointer-events:none;z-index:3;
  background:linear-gradient(145deg,var(--ads-accent,#7c83ff),rgba(255,255,255,.06) 36%,rgba(255,255,255,.02) 64%,var(--ads-accent2,#c084fc));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;opacity:.8}
#ads-dock .ads-glow{position:absolute;width:230px;height:230px;right:-95px;top:-125px;border-radius:50%;pointer-events:none;z-index:0;
  background:radial-gradient(circle,var(--ads-accent,#7c83ff) 0%,transparent 66%);opacity:.34}
#ads-dock.fx-glow .ads-glow{animation:adsGlowPulse 6s ease-in-out infinite}
html.ads-fx-slow #ads-dock .ads-glow{animation:none}
#ads-dock .ads-wm{position:absolute;right:-16px;bottom:-20px;width:118px;height:118px;color:#fff;opacity:.055;transform:rotate(-14deg);pointer-events:none;z-index:0}
#ads-dock .ads-wm svg{display:block;width:100%;height:100%}
#ads-dock.set .ads-wm,#ads-dock.min .ads-wm{display:none}
#ads-dock .ads-head{position:relative;z-index:1;display:flex;align-items:center;gap:10px;margin:0;padding:12px 10px 10px 12px;background:none;cursor:grab}
#ads-dock .ads-head:active{cursor:grabbing}
#ads-dock .ads-logo{width:32px;height:32px;flex:none;border-radius:10px;display:grid;place-items:center;color:#fff;
  background:linear-gradient(135deg,var(--ads-accent,#7c83ff),var(--ads-accent2,#c084fc));
  box-shadow:0 6px 16px -6px var(--ads-accent,#7c83ff),inset 0 1px 0 rgba(255,255,255,.3)}
#ads-dock .ads-logo svg{display:block;width:19px;height:19px}
#ads-dock[data-theme=black] .ads-logo{background:linear-gradient(145deg,#2a2a30,#050506);color:#f4f1ea;
  box-shadow:0 0 0 1px rgba(255,255,255,.14),0 6px 18px -6px rgba(0,0,0,.9)}
#ads-dock .ads-title{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.15}
#ads-dock .ads-title b{font-weight:700;font-size:14px;color:#fff}
#ads-dock .ads-title small{font-size:11px;color:rgba(255,255,255,.5);margin-top:2px}
#ads-dock .ads-ib{width:28px;height:28px;min-width:0;flex:none;display:grid;place-items:center;margin:0;padding:0;border:0;border-radius:9px;
  background:rgba(255,255,255,.06);color:rgba(255,255,255,.75);cursor:pointer;outline:none;box-shadow:none;transition:background .15s,color .15s}
#ads-dock .ads-ib:hover{background:rgba(255,255,255,.13);color:#fff}
#ads-dock .ads-ib svg{display:block;transition:transform .25s}
#ads-dock.set .ads-gear{background:var(--ads-accent,#7c83ff);color:#fff}
#ads-dock.min .ads-min svg{transform:rotate(180deg)}
#ads-dock .ads-body{position:relative;z-index:1;margin:0;padding:2px 12px 12px;display:flex;flex-direction:column;gap:9px}
#ads-dock .ads-stat{display:flex;align-items:center;gap:8px;min-height:18px}
#ads-dock .ads-led{width:8px;height:8px;border-radius:50%;background:#52525b;flex:none}
#ads-dock .ads-led.on{background:#22c55e;animation:adsPulse 1.6s infinite}
#ads-dock .ads-status{flex:1;min-width:0;font-size:12px;color:rgba(255,255,255,.55);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ads-dock .ads-status b{color:#fff;font-weight:600}
#ads-dock input#ads-ai-hint{display:block;width:100%;height:36px;margin:0;padding:0 12px;border:0;border-radius:11px;
  background:rgba(0,0,0,.34);color:#f1f1f4;box-shadow:inset 0 0 0 1px rgba(255,255,255,.09);
  font:12.5px "Segoe UI",system-ui,sans-serif;outline:none;user-select:text;transition:box-shadow .2s}
#ads-dock input#ads-ai-hint::placeholder{color:rgba(255,255,255,.36);opacity:1}
#ads-dock input#ads-ai-hint:focus{box-shadow:inset 0 0 0 1px var(--ads-accent,#7c83ff),0 0 0 3px rgba(255,255,255,.05)}
#ads-dock .ads-row{display:flex;gap:8px}
#ads-dock .ads-btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;height:38px;min-width:0;margin:0;padding:0 10px;
  border:0;border-radius:12px;cursor:pointer;color:#fff;font:600 13px/1 "Segoe UI",system-ui,sans-serif;white-space:nowrap;outline:none;
  position:relative;overflow:hidden;text-transform:none;transition:transform .12s,filter .2s,box-shadow .2s,background .2s}
#ads-dock .ads-btn svg{display:block;flex:none}
#ads-dock .ads-btn:hover{filter:brightness(1.1)}
#ads-dock .ads-btn:active{transform:scale(.97)}
#ads-dock .ads-btn:disabled{cursor:default;filter:saturate(.75)}
#ads-dock #ads-ai-btn{background:var(--ads-btn,linear-gradient(135deg,#6366f1,#a855f7));
  box-shadow:0 8px 20px -8px var(--ads-accent,#7c83ff),inset 0 1px 0 rgba(255,255,255,.22)}
#ads-dock #ads-ai-btn::after{content:"";position:absolute;top:0;bottom:0;left:-70%;width:45%;pointer-events:none;
  background:linear-gradient(100deg,transparent,rgba(255,255,255,.32),transparent);transform:skewX(-20deg);transition:left .7s ease}
#ads-dock #ads-ai-btn:hover::after{left:130%}
#ads-dock #ads-pilot-btn{background:rgba(255,255,255,.06);color:#ececf1;box-shadow:inset 0 0 0 1px rgba(255,255,255,.13)}
#ads-dock #ads-pilot-btn:hover{background:rgba(255,255,255,.11)}
#ads-dock #ads-pilot-btn.on{background:rgba(34,197,94,.16);color:#bbf7d0;box-shadow:inset 0 0 0 1px rgba(34,197,94,.65),0 0 18px -6px #22c55e}
#ads-dock .ads-red{display:block;width:7px;height:7px;border-radius:50%;background:#fff;box-shadow:0 0 6px rgba(255,255,255,.6);flex:none}
#ads-dock .ads-spin{display:block;width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;animation:adsSpin .8s linear infinite;flex:none}
#ads-dock .ads-settings{display:none;position:relative;z-index:1;border-top:1px solid rgba(255,255,255,.07)}
#ads-dock.set{width:min(372px,calc(100vw - 8px))}
#ads-dock.set .ads-settings{display:block}
#ads-dock.min .ads-settings,#ads-dock.min .ads-body{display:none}
#ads-dock.min{width:auto}
#ads-dock.min .ads-head{padding:8px}
#ads-dock.min .ads-title small{display:none}
#ads-dock .ads-settings iframe{display:block;width:100%;margin:0;border:0;background:transparent;color-scheme:dark}
#ads-dock .ads-team-btn{position:relative}
#ads-dock .ads-team-n{position:absolute;right:-4px;top:-4px;min-width:15px;height:15px;padding:0 3px;border-radius:8px;background:#3f3f46;color:#fff;font:700 9.5px/15px "Segoe UI",system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #0b0b0d}
#ads-dock .ads-team-n:empty{display:none}
#ads-dock .ads-team-btn.unread .ads-team-n{background:var(--ads-accent,#7c83ff);animation:adsPulse 1.6s infinite}
#ads-dock.team .ads-team-btn{background:var(--ads-accent,#7c83ff);color:#fff}
#ads-dock .ads-team{display:none;position:relative;z-index:1;border-top:1px solid rgba(255,255,255,.07);padding:10px 12px 12px}
#ads-dock.team .ads-team{display:block}
#ads-dock.min .ads-team{display:none}
#ads-dock.team{width:min(320px,calc(100vw - 16px))}
@media (max-width:600px){#ads-dock{right:8px;bottom:12px}#ads-dock .ads-log{height:min(230px,38vh)}#ads-dock .ads-send input{font-size:16px}#ads-dock .ads-ib{min-width:34px;min-height:34px}}
#ads-dock .ads-who{display:flex;flex-wrap:wrap;gap:5px;margin:0 0 8px}
#ads-dock .ads-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:4px 8px;border-radius:9px;background:rgba(255,255,255,.06);font-size:11.5px;color:#e4e4e7}
#ads-dock .ads-chip i{display:block;width:7px;height:7px;border-radius:50%;background:#22c55e;flex:none}
#ads-dock .ads-chip i.pilot{background:var(--ads-accent,#a1a1aa)}
#ads-dock .ads-chip i.away{background:#71717a}
#ads-dock .ads-chip b{font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:130px}
#ads-dock .ads-chip small{color:rgba(255,255,255,.45);font-size:10.5px;white-space:nowrap}
#ads-dock .ads-chip em{font-style:normal;font-size:10px;color:rgba(255,255,255,.4);padding:1px 5px;border-radius:6px;background:rgba(255,255,255,.06)}
#ads-dock .ads-chip em.old{color:#fbbf24;background:rgba(251,191,36,.14)}
#ads-dock .ads-chip.me{box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)}
#ads-dock .ads-log{height:230px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;margin:0;padding:8px;border-radius:11px;background:rgba(0,0,0,.3);box-shadow:inset 0 0 0 1px rgba(255,255,255,.07);user-select:text;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent}
#ads-dock .ads-msg{max-width:88%;align-self:flex-start;padding:6px 9px;border-radius:10px;background:rgba(255,255,255,.07)}
#ads-dock .ads-msg.me{align-self:flex-end;background:color-mix(in srgb,var(--ads-accent,#7c83ff) 28%,transparent)}
#ads-dock .ads-mh{display:flex;gap:6px;align-items:baseline;font-size:10.5px;color:rgba(255,255,255,.45);margin:0 0 2px}
#ads-dock .ads-mh b{color:#fff;font-weight:600;font-size:11px}
#ads-dock .ads-mt{font-size:12.5px;line-height:1.35;color:#ececf1;white-space:pre-wrap;word-break:break-word}
#ads-dock .ads-empty{font-size:12px;color:rgba(255,255,255,.42);margin:auto;text-align:center}
#ads-dock .ads-send{display:flex;gap:6px;margin:8px 0 0}
#ads-dock .ads-send input{flex:1;min-width:0;height:34px;margin:0;padding:0 11px;border:0;border-radius:10px;background:rgba(0,0,0,.34);color:#f1f1f4;box-shadow:inset 0 0 0 1px rgba(255,255,255,.09);font:12.5px "Segoe UI",system-ui,sans-serif;outline:none;user-select:text}
#ads-dock .ads-send input::placeholder{color:rgba(255,255,255,.36);opacity:1}
#ads-dock .ads-send input:focus{box-shadow:inset 0 0 0 1px var(--ads-accent,#7c83ff)}
#ads-dock .ads-send .ads-ib{width:34px;height:34px;border-radius:10px;background:var(--ads-btn,#3f3f46);color:#fff}
`;
  const DOCK_KEYFRAMES = `
#ads-dock{right:18px;bottom:96px}
@keyframes adsPulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.6)}70%{box-shadow:0 0 0 7px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}
@keyframes adsSpin{to{transform:rotate(360deg)}}
@keyframes adsGlowPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.25)}}
`;
  function paintDockTheme(dock) {
    const t = THEMES[curTheme] || THEMES.classic;
    dock.dataset.theme = curTheme;
    dock.querySelector('.ads-logo').innerHTML = GLYPHS[t.glyph];
    dock.querySelector('.ads-wm').innerHTML = GLYPHS[t.glyph];
  }

  // Своя панель: перетаскивается за заголовок, место и «свёрнуто» запоминаются.
  function getDock() {
    let dock = document.getElementById('ads-dock');
    if (dock) return dock;
    if (!document.getElementById('ads-dock-css')) {
      const css = document.createElement('style');
      css.id = 'ads-dock-css';
      css.textContent = importantCss(DOCK_CSS) + DOCK_KEYFRAMES;
      document.head.appendChild(css);
    }
    dock = document.createElement('div');
    dock.id = 'ads-dock';
    dock.className = 'notranslate';
    dock.setAttribute('translate', 'no'); // переводчик сайта не трогает надписи панели
    if (fxName !== 'none') dock.classList.add('fx-glow');
    dock.innerHTML = '<div class="ads-glow"></div><div class="ads-wm"></div>' +
      '<div class="ads-head"><span class="ads-logo"></span>' +
      '<span class="ads-title"><b>AlphaDate</b><small>ИИ-ассистент</small></span>' +
      '<button class="ads-ib ads-team-btn" type="button" title="Команда: кто онлайн и чат">' + ICONS.team + '<span class="ads-team-n"></span></button>' +
      '<button class="ads-ib ads-gear" type="button" title="Настройки и темы">' + ICONS.sliders + '</button>' +
      '<button class="ads-ib ads-min" type="button" title="Свернуть / развернуть">' + ICONS.chevron + '</button></div>' +
      '<div class="ads-body"><div class="ads-stat"><span class="ads-led"></span><div class="ads-status"></div></div>' +
      '<div class="ads-slot-hint"></div><div class="ads-row"></div>' +
      '</div>' +
      '<div class="ads-settings"></div>';
    paintDockTheme(dock);
    document.body.appendChild(dock);
    teamMount(dock);

    // Сохранённое место и свёрнутость.
    chrome.storage.local.get(['dockPos', 'dockMin']).then((st) => {
      if (st.dockMin) dock.classList.add('min');
      if (st.dockPos) placeDock(dock, st.dockPos.left, st.dockPos.top);
    }).catch(() => {});
    const keepOnScreen = () => {
      const p = dock.getBoundingClientRect();
      if (dock.style.left || p.top < 4 || p.bottom > window.innerHeight - 4) placeDock(dock, p.left, p.top);
    };
    dock.querySelector('.ads-min').addEventListener('click', (e) => {
      e.stopPropagation();
      const min = dock.classList.toggle('min');
      if (min) dock.classList.remove('set');
      chrome.storage.local.set({ dockMin: min });
      keepOnScreen();
    });

    // Кнопка настроек: открывает/закрывает все настройки расширения прямо в панели.
    dock.querySelector('.ads-gear').addEventListener('click', (e) => {
      e.stopPropagation();
      const box = dock.querySelector('.ads-settings');
      if (!box.firstChild) {
        const fr = document.createElement('iframe');
        fr.src = chrome.runtime.getURL('popup.html?embed=1');
        fr.setAttribute('allowtransparency', 'true');
        box.appendChild(fr);
      }
      box.firstChild.style.height = Math.max(280, Math.min(560, window.innerHeight - 200)) + 'px';
      if (dock.classList.contains('min')) {
        dock.classList.remove('min');
        chrome.storage.local.set({ dockMin: false });
      }
      dock.classList.toggle('set');
      dock.classList.remove('team');
      keepOnScreen(); // панель с настройками целиком на экране
    });

    // Перетаскивание за заголовок.
    const head = dock.querySelector('.ads-head');
    head.style.touchAction = 'none';
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ads-ib') || e.button > 0) return;
      e.preventDefault();
      const r = dock.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (ev) => placeDock(dock, ev.clientX - dx, ev.clientY - dy);
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        document.removeEventListener('pointercancel', up);
        const p = dock.getBoundingClientRect();
        chrome.storage.local.set({ dockPos: { left: Math.round(p.left), top: Math.round(p.top) } });
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
      document.addEventListener('pointercancel', up);
    });
    window.addEventListener('resize', () => {
      const p = dock.getBoundingClientRect();
      if (dock.style.left) placeDock(dock, p.left, p.top);
    });

    setInterval(updateDockStatus, 1500);
    updateDockStatus();
    return dock;
  }
  function placeDock(dock, left, top) {
    const w = dock.offsetWidth || 250, h = dock.offsetHeight || 120;
    left = Math.max(4, Math.min(window.innerWidth - w - 4, left));
    top = Math.max(4, Math.min(window.innerHeight - h - 4, top));
    Object.assign(dock.style, { left: left + 'px', top: top + 'px', right: 'auto', bottom: 'auto' });
  }
  function updateDockStatus() {
    const dock = document.getElementById('ads-dock');
    if (!dock) return;
    dock.querySelector('.ads-led').classList.toggle('on', pilot.running);
    const st = dock.querySelector('.ads-status');
    st.innerHTML = pilot.running
      ? 'Автопилот: <b>' + escapeHtml(pilot.current || 'жду новых') + '</b> · ✓' + pilot.sent + ' ⏭' + pilot.skipped
      : 'Автопилот выключен';
  }
  function escapeHtml(t) {
    return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // Кнопка автопилота рядом с кнопкой ИИ.
  function updatePilotBtn() {
    const b = document.getElementById('ads-pilot-btn');
    if (!b) return;
    b.innerHTML = pilot.running ? ICONS.pause + '<span>Стоп</span>' : ICONS.play + '<span>Автопилот</span>';
    b.classList.toggle('on', pilot.running);
    updateDockStatus();
  }
  function makePilotBtn() {
    if (document.getElementById('ads-pilot-btn')) return;
    const b = document.createElement('button');
    b.id = 'ads-pilot-btn';
    b.type = 'button';
    b.className = 'ads-btn';
    b.title = 'Сам выбирает мужчину, пишет заготовку и присылает в Telegram на подтверждение';
    b.addEventListener('click', () => chrome.storage.local.set({ tgPilot: !pilot.running }));
    getDock().querySelector('.ads-row').prepend(b);
    updatePilotBtn();
  }

  function makeUI() {
    if (document.getElementById('ads-ai-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'ads-ai-btn';
    btn.type = 'button';
    btn.className = 'ads-btn';
    let aiKey = '';
    const paintAi = (text, busy) => {
      const red = !busy && detectFreeUser();
      const k = text + '|' + !!busy + '|' + red;
      if (k === aiKey) return;
      aiKey = k;
      btn.innerHTML = (busy ? '<span class="ads-spin"></span>' : ICONS.spark) + '<span>' + text + '</span>' +
        (red ? '<i class="ads-red" title="Красный бесплатник"></i>' : '');
    };
    paintAi('ИИ');
    btn.title = 'Написать заготовку в поле ввода (сама не отправляет)';

    // Поле подсказки (что учесть в ответе) — раскрывается по правому клику.
    const hint = document.createElement('input');
    hint.id = 'ads-ai-hint';
    hint.placeholder = 'Подсказка (необязательно): о чём ответить…';
    hint.placeholder = 'Подсказка для ИИ (необязательно)';



    async function generate() {
      const input = findInput();
      if (!input) { alert('Не нашёл поле ввода — откройте чат.'); return; }

      btn.disabled = true;
      try {
        // Сначала подтягиваем историю прокруткой вверх, потом читаем.
        paintAi('Читаю чат', true);
        await autoScrollHistory();

        const ctx = collectContext();
        if (ctx.section === 'chat' && !ctx.transcript) {
          alert('Не удалось прочитать переписку.'); return;
        }

        paintAi('Думаю', true);
        const res = await chrome.runtime.sendMessage(await dsRequestFull(ctx, hint.value.trim()));
        if (!res || !res.ok) throw new Error(res ? res.error : 'нет ответа');
        setInputValue(input, res.text);
        hint.value = '';
        // Если включено подтверждение через Telegram — отправим черновик туда.
        if (tgSettings.tgApprove) {
          const r = await TG.ask(res.text, ctx);
          if (r && r.ok) btn.dataset.sent = 'tg';
          else if (r && r.error) alert('Telegram: ' + r.error);
        }
      } catch (e) {
        const m = String(e.message || e);
        if (/context invalidated|Extension context/i.test(m)) {
          alert('Расширение было обновлено. Обновите страницу (F5) и попробуйте снова.');
        } else {
          alert('DeepSeek: ' + m);
        }
      } finally {
        paintAi(btnLabel());
        btn.disabled = false;
      }
    }

    // Подпись кнопки: раздел + красный индикатор для бесплатника.
    function btnLabel() {
      const s = detectSection();
      if (s === 'sender') return detectSenderTab() === 'letter' ? 'ИИ письмо' : 'ИИ инвайт';
      return s === 'chance' ? 'ИИ инвайт' : 'ИИ ответ';
    }
    setInterval(() => {
      if (btn.disabled) return;
      paintAi(btnLabel());
    }, 1500);

    btn.addEventListener('click', generate);
    hint.addEventListener('keydown', (e) => { if (e.key === 'Enter') generate(); });

    paintAi(btnLabel());
    const dock = getDock();
    dock.querySelector('.ads-row').appendChild(btn);
    dock.querySelector('.ads-slot-hint').appendChild(hint);
    LOG('панель расширения добавлена');
  }

  // Сайт — одностраничное приложение: элементы появляются и пересоздаются, поэтому проверяем по таймеру.
  setInterval(() => {
    attachNotifPanel();
    attachChatList();
    checkChatList();
    checkTitle();
    makeUI();
    makePilotBtn();
    checkAutoReply();
  }, 1000);

  // Опрос Telegram: кнопки ✅/🔄/❌ и команды /go /stop /status.
  // Пока бот не подключён (нет chat_id), фон сразу возвращает пустой список.
  setInterval(() => {
    TG.poll();
    if (tgSettings.tgPilot && !pilot.running) pilotStart(); // например, после F5
  }, 3000);

  LOG('запущено');
})();
