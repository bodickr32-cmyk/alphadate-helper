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
        if (video) txt = role === 'man' ? '(прислал видео)' : '(ты отправила видео)';
        else if (big) txt = role === 'man' ? '(прислал фото)' : '(ты отправила фото)';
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
      section, mode, header, free, messages, transcript, lastRole, mineAfter,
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
      type: 'DEEPSEEK', mode, free: ctx.free,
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
    classic: { hue: null, bg: '#1c1d22', border: '#2f3442', head: 'linear-gradient(90deg,#1f2f6b,#4a1d6b)', btn: 'linear-gradient(90deg,#3b3fd8,#a21c86)', accent: '#6d5dfc' },
    black:   { hue: 0, sat: 0, bg: '#0b0b0d', border: '#2a2a2f', head: 'linear-gradient(90deg,#000,#26262b)', btn: 'linear-gradient(90deg,#52525b,#27272a)', accent: '#e4e4e7' },
    violet:  { hue: 270, bg: '#1d1726', border: '#3a2d52', head: 'linear-gradient(90deg,#3b1d6b,#6b1d5e)', btn: 'linear-gradient(90deg,#7c3aed,#c026d3)', accent: '#a855f7' },
    rose:    { hue: 335, bg: '#24161d', border: '#4d2738', head: 'linear-gradient(90deg,#6b1d45,#9d174d)', btn: 'linear-gradient(90deg,#db2777,#f43f5e)', accent: '#f472b6' },
    ocean:   { hue: 182, bg: '#13201f', border: '#1f4144', head: 'linear-gradient(90deg,#0f4c5c,#115e59)', btn: 'linear-gradient(90deg,#0891b2,#14b8a6)', accent: '#2dd4bf' },
    emerald: { hue: 150, bg: '#141f18', border: '#24432f', head: 'linear-gradient(90deg,#14532d,#166534)', btn: 'linear-gradient(90deg,#16a34a,#65a30d)', accent: '#4ade80' },
    gold:    { hue: 32,  bg: '#211b13', border: '#4a3a22', head: 'linear-gradient(90deg,#5b3a0f,#7c2d12)', btn: 'linear-gradient(90deg,#d97706,#ea580c)', accent: '#fbbf24' }
  };
  let themeHue = null;
  let themeSat = 1;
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
    const dim = themeSat ? 1 : 0.75; // чёрная тема темнее
    if (prop === 'background-color') {
      if (accent) return tint(s, themeSat ? l : Math.min(l, 0.3), c.a);
      if (l > 0.8 && s < 0.3) return tint(0.3, (0.07 + (l - 0.8) * 0.5) * dim, c.a);       // белые и светлые поверхности
      if (l > 0.8) {
        // Светлые цветные: его пузыри почти белые (l≈0.97) -> тёмные; твои голубые (l≈0.89) -> светлее и в цвете темы.
        const k = Math.min(1, Math.max(0, (0.98 - l) / 0.1));
        return tint(0.3 + k * 0.4, 0.13 * dim + k * 0.12, c.a);
      }
      if (s < 0.3 && l >= 0.32) return tint(0.25, (0.16 + (l - 0.32) * 0.25) * dim, c.a);  // серые плашки
      if (s < 0.3) return tint(0.3, Math.max(l, 0.045) * dim, c.a);                      // уже тёмное
      return null;
    }
    if (prop === 'border-color') {
      if (accent) return tint(s, l, c.a);
      if (l > 0.6 || s < 0.3) return tint(0.25, 0.26 * (themeSat ? 1 : 0.9), c.a);
      return null;
    }
    // Текст и иконки: тёмное -> светлое, синие акценты -> светлый оттенок темы.
    if (accent && s >= 0.45) return tint(Math.max(s, 0.5), Math.max(l, 0.66), c.a);
    if (s < 0.45 && l < 0.8) return tint(0.12, 0.93 - l * 0.35, c.a);
    return null;
  }
  // Перекраска через стили: читаем правила сайта и подкладываем свои тёмные с !important.
  // Так новые элементы, всплывашки, наведение и загрузка сразу тёмные, без белой вспышки.
  function applyTheme(name) {
    const t = THEMES[name] || THEMES.classic;
    const root = document.documentElement;
    root.style.setProperty('--ads-bg', t.bg);
    root.style.setProperty('--ads-border', t.border);
    root.style.setProperty('--ads-head', t.head);
    root.style.setProperty('--ads-btn', t.btn);
    root.style.setProperty('--ads-accent', t.accent);
    restoreSite();
    themeHue = t.hue;
    themeSat = t.sat == null ? 1 : t.sat;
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
  chrome.storage.local.get('adsTheme').then((s) => applyTheme(s.adsTheme || 'classic')).catch(() => {});
  chrome.storage.onChanged.addListener((ch) => { if ('adsTheme' in ch) applyTheme(ch.adsTheme.newValue || 'classic'); });

  // ===================== Эффекты поверх сайта (не мешают кликам) =====================
  // Частицы на трёх планах глубины, со свечением из заранее нарисованных спрайтов, движение по времени.
  let fxName = 'none', fxRaf = 0, fxParts = [], fxCanvas = null, fxCtx = null, fxAurora = null, fxSprites = null, fxLast = 0, fxT = 0;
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
  background:radial-gradient(circle,#22d3ee 0%,transparent 62%);animation:adsA2 34s ease-in-out infinite alternate}
#ads-aurora i:nth-child(3){width:60vmax;height:60vmax;left:18vw;bottom:-38vmax;filter:blur(90px);opacity:.32;
  background:radial-gradient(circle,#d946ef 0%,transparent 62%);animation:adsA3 40s ease-in-out infinite alternate}
#ads-aurora i:nth-child(4){width:150vw;height:26vh;left:-25vw;top:6vh;filter:blur(55px);opacity:.22;border-radius:50%;
  background:linear-gradient(90deg,transparent 5%,var(--ads-accent,#a855f7) 30%,#2dd4bf 55%,#a78bfa 75%,transparent 95%);
  transform:rotate(-7deg);animation:adsA4 22s ease-in-out infinite alternate}
@keyframes adsA1{to{transform:translate(28vw,18vh) scale(1.25)}}
@keyframes adsA2{to{transform:translate(-24vw,28vh) scale(.85)}}
@keyframes adsA3{to{transform:translate(16vw,-24vh) scale(1.18)}}
@keyframes adsA4{0%{transform:rotate(-7deg) translateY(0) scaleX(1)}50%{transform:rotate(-2deg) translateY(5vh) scaleX(1.12)}100%{transform:rotate(5deg) translateY(2vh) scaleX(.95)}}
html.ads-noeffects #ads-fx,html.ads-noeffects #ads-aurora{display:none!important}
#ads-dock.fx-glow{animation:adsGlow 4s ease-in-out infinite}
@keyframes adsGlow{0%,100%{box-shadow:0 10px 30px rgba(0,0,0,.45),0 0 0 0 transparent}50%{box-shadow:0 10px 30px rgba(0,0,0,.45),0 0 22px 1px var(--ads-accent,#6d5dfc)}}
`;
    document.head.appendChild(css);
  }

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
    else if (kind === 'sparkles') { p.y = rnd(0, H); p.life = rnd(70, 160); p.size = 26 + z * 50; p.rot = rnd(0, 1.57); p.gold = Math.random() < 0.6; }
    else if (kind === 'fireflies') { p.y = rnd(0, H); p.vx = rnd(-0.3, 0.3); p.vy = rnd(-0.3, 0.3); p.size = 26 + z * 44; p.warm = Math.random() < 0.55; p.sp = rnd(0.02, 0.05); }
    return p;
  }
  function fxCount(kind) {
    const area = innerWidth * innerHeight;
    const per = { snow: 11000, hearts: 52000, bubbles: 60000, sparkles: 38000, fireflies: 42000 }[kind] || 50000;
    return Math.max(10, Math.min(kind === 'snow' ? 140 : 45, Math.round(area / per)));
  }
  function fxFrame(now) {
    fxRaf = requestAnimationFrame(fxFrame);
    if (document.hidden || !fxCtx || !fxSprites) { fxLast = now; return; }
    const dt = Math.min(3, (now - (fxLast || now)) / 16.67) || 1;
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
    fxName = name === 'snow' || name === 'hearts' || name === 'sparkles' || name === 'bubbles' || name === 'fireflies' || name === 'aurora' ? name : 'none';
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
    else if ('adsTheme' in ch && fxName !== 'none') setTimeout(() => applyEffect(fxName), 60); // цвета эффекта под новую тему
  });


  // ===================== Панель расширения =====================
  // Своя панель: перетаскивается за заголовок, место и «свёрнуто» запоминаются.
  function getDock() {
    let dock = document.getElementById('ads-dock');
    if (dock) return dock;
    if (!document.getElementById('ads-dock-css')) {
      const css = document.createElement('style');
      css.id = 'ads-dock-css';
      css.textContent = `
#ads-dock{position:fixed;z-index:2147483646;right:18px;bottom:96px;width:250px;background:var(--ads-bg,#1c1d22);
  border:1px solid var(--ads-border,#2f3442);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.45);
  font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dfe3ea;overflow:hidden;user-select:none}
#ads-dock .ads-head{display:flex;align-items:center;gap:8px;padding:9px 10px 9px 12px;cursor:grab;
  background:var(--ads-head,linear-gradient(90deg,#1f2f6b,#4a1d6b));}
#ads-dock .ads-head:active{cursor:grabbing}
#ads-dock .ads-title{flex:1;font-weight:700;font-size:13px;letter-spacing:.2px;color:#fff}
#ads-dock .ads-led{width:8px;height:8px;border-radius:50%;background:#6b7280;flex:none}
#ads-dock .ads-led.on{background:#22c55e;box-shadow:0 0 0 0 rgba(34,197,94,.7);animation:adsPulse 1.6s infinite}
@keyframes adsPulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.6)}70%{box-shadow:0 0 0 7px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}
#ads-dock .ads-min,#ads-dock .ads-gear{background:none;border:0;color:#cfd6ff;font-size:16px;line-height:1;cursor:pointer;padding:0 2px}
#ads-dock .ads-gear{font-size:15px;opacity:.85}
#ads-dock .ads-gear:hover,#ads-dock .ads-min:hover{opacity:1;color:#fff}
#ads-dock.set .ads-gear{color:var(--ads-accent,#6d5dfc);opacity:1}
#ads-dock .ads-settings{display:none;border-top:1px solid var(--ads-border,#2f3442)}
#ads-dock.set{width:340px}
#ads-dock.set .ads-settings{display:block}
#ads-dock.min .ads-settings{display:none}
#ads-dock .ads-settings iframe{display:block;width:100%;border:0;background:transparent}
#ads-dock .ads-body{padding:10px 12px 12px;display:flex;flex-direction:column;gap:8px}
#ads-dock.min .ads-body{display:none}
#ads-dock.min{width:auto}
#ads-dock .ads-status{font-size:12px;color:#9aa3b2;min-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ads-dock .ads-status b{color:#dfe3ea;font-weight:600}
#ads-dock input#ads-ai-hint{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid #343a48;border-radius:8px;
  background:#121318;color:#e5e7eb;font:12px system-ui,sans-serif;outline:none;user-select:text}
#ads-dock input#ads-ai-hint:focus{border-color:var(--ads-accent,#6d5dfc)}
#ads-dock .ads-row{display:flex;gap:8px}
#ads-dock .ads-btn{flex:1;padding:9px 8px;border:0;border-radius:10px;cursor:pointer;color:#fff;
  font:600 13px system-ui,sans-serif;white-space:nowrap;transition:filter .15s,transform .05s}
#ads-dock .ads-btn:hover{filter:brightness(1.12)}
#ads-dock .ads-btn:active{transform:translateY(1px)}
#ads-dock .ads-btn:disabled{opacity:.6;cursor:default}
#ads-dock #ads-ai-btn{background:var(--ads-btn,linear-gradient(90deg,#3b3fd8,#a21c86))}
#ads-dock #ads-pilot-btn{background:#2a2e39;border:1px solid #3a4050}
#ads-dock #ads-pilot-btn.on{background:#14532d;border-color:#22c55e}
`;
      document.head.appendChild(css);
    }
    dock = document.createElement('div');
    dock.id = 'ads-dock';
    if (fxName !== 'none') dock.classList.add('fx-glow');
    dock.innerHTML = '<div class="ads-head"><span class="ads-led"></span><span class="ads-title">AlphaDate · ИИ</span>' +
      '<button class="ads-gear" type="button" title="Настройки и темы">⚙</button>' +
      '<button class="ads-min" type="button" title="Свернуть / развернуть">–</button></div>' +
      '<div class="ads-body"><div class="ads-status"></div><div class="ads-slot-hint"></div><div class="ads-row"></div></div>' +
      '<div class="ads-settings"></div>';
    document.body.appendChild(dock);

    // Сохранённое место и свёрнутость.
    chrome.storage.local.get(['dockPos', 'dockMin']).then((st) => {
      if (st.dockPos) placeDock(dock, st.dockPos.left, st.dockPos.top);
      if (st.dockMin) dock.classList.add('min');
      dock.querySelector('.ads-min').textContent = dock.classList.contains('min') ? '+' : '–';
    }).catch(() => {});
    dock.querySelector('.ads-min').addEventListener('click', (e) => {
      e.stopPropagation();
      const min = dock.classList.toggle('min');
      if (min) dock.classList.remove('set');
      e.target.textContent = min ? '+' : '–';
      chrome.storage.local.set({ dockMin: min });
    });

    // Шестерёнка: открывает/закрывает все настройки расширения прямо в панели.
    dock.querySelector('.ads-gear').addEventListener('click', (e) => {
      e.stopPropagation();
      const box = dock.querySelector('.ads-settings');
      if (!box.firstChild) {
        const fr = document.createElement('iframe');
        fr.src = chrome.runtime.getURL('popup.html?embed=1');
        box.appendChild(fr);
      }
      box.firstChild.style.height = Math.max(260, Math.min(520, window.innerHeight - 220)) + 'px';
      if (dock.classList.contains('min')) {
        dock.classList.remove('min');
        dock.querySelector('.ads-min').textContent = '–';
        chrome.storage.local.set({ dockMin: false });
      }
      dock.classList.toggle('set');
      // Чтобы панель с настройками целиком помещалась на экране.
      const p = dock.getBoundingClientRect();
      if (dock.style.left || p.top < 4 || p.bottom > window.innerHeight - 4) placeDock(dock, p.left, p.top);
    });

    // Перетаскивание за заголовок.
    const head = dock.querySelector('.ads-head');
    head.addEventListener('mousedown', (e) => {
      if (e.target.closest('.ads-min, .ads-gear')) return;
      e.preventDefault();
      const r = dock.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (ev) => placeDock(dock, ev.clientX - dx, ev.clientY - dy);
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        const p = dock.getBoundingClientRect();
        chrome.storage.local.set({ dockPos: { left: Math.round(p.left), top: Math.round(p.top) } });
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    window.addEventListener('resize', () => {
      const p = dock.getBoundingClientRect();
      if (dock.style.left) placeDock(dock, p.left, p.top);
    });

    setInterval(updateDockStatus, 1500);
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
    b.textContent = pilot.running ? '⏸ Стоп' : '▶ Автопилот';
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
    btn.textContent = '🤖 ИИ';
    btn.className = 'ads-btn';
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
        btn.textContent = '… читаю чат';
        await autoScrollHistory();

        const ctx = collectContext();
        if (ctx.section === 'chat' && !ctx.transcript) {
          alert('Не удалось прочитать переписку.'); return;
        }

        btn.textContent = '… думаю';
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
        btn.textContent = btnLabel();
        btn.disabled = false;
      }
    }

    // Подпись кнопки: раздел + красный индикатор для бесплатника.
    function btnLabel() {
      const s = detectSection();
      if (s === 'sender') {
        return '🤖 ' + (detectSenderTab() === 'letter' ? 'ИИ письмо' : 'ИИ инвайт');
      }
      const dot = detectFreeUser() ? '🔴 ' : '🤖 ';
      return dot + (s === 'chance' ? 'ИИ инвайт' : 'ИИ ответ');
    }
    setInterval(() => {
      if (btn.disabled) return;
      btn.textContent = btnLabel();
    }, 1500);

    btn.addEventListener('click', generate);
    hint.addEventListener('keydown', (e) => { if (e.key === 'Enter') generate(); });

    btn.textContent = btnLabel();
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
