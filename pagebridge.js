// Мостик к данным самого сайта. Работает в мире страницы (world: MAIN), потому что
// данные чатов лежат внутри React-приложения AlphaDate, а обычный скрипт расширения их не видит.
// Только читает данные чатов (траты, VIP, часовой пояс) и ставит метки (data-атрибуты) на карточки и страницу.
// Ничего не отправляет, ничего не нажимает, вход и токены не трогает.
(() => {
  if (window.__adsBridge) return;
  window.__adsBridge = true;

  let store = null;
  function findStore() {
    const root = document.getElementById('root');
    if (!root) return null;
    const key = Object.keys(root).find((k) => k.startsWith('__reactContainer'));
    if (!key) return null;
    const stack = [root[key]];
    for (let n = 0; stack.length && n < 6000; n++) {
      const f = stack.pop();
      if (!f) continue;
      const p = f.memoizedProps;
      if (p && p.store && typeof p.store.getState === 'function') return p.store;
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return null;
  }

  // Данные чата, которые сайт передал в карточку.
  function itemOf(el) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key && el[key];
    for (let i = 0; f && i < 8; i++, f = f.return) {
      const p = f.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      const it = p.item;
      if (it && typeof it === 'object' && 'chat_uid' in it && 'male_external_id' in it) return it;
    }
    return null;
  }

  function setAttr(el, name, val) {
    if (!el) return;
    if (val == null) { if (el.hasAttribute(name)) el.removeAttribute(name); }
    else if (el.getAttribute(name) !== val) el.setAttribute(name, val);
  }

  const CARD = '[class*="clmn_2_chat_block_item-"]';
  const CARD_RE = /(^|\s)clmn_2_chat_block_item-[A-Za-z0-9]+/;

  function tagCards() {
    for (const card of document.querySelectorAll(CARD)) {
      if (!CARD_RE.test(card.className || '')) continue;
      const it = itemOf(card);
      if (!it) continue;
      setAttr(card.querySelector('[class*="clmn_2_chat_block_item_left-"]'), 'data-ads-vip', +it.is_vip ? '1' : null);
    }
  }

  // Часовой пояс мужчины из открытого чата: ищем по его ID из шапки.
  function tagHeader() {
    const html = document.documentElement;
    const head = document.querySelector('[class*="chat_head-"]');
    const id = head && ((head.innerText || '').match(/ID\s*(\d{5,})/) || [])[1];
    let tz = null;
    if (id && store) {
      const s = store.getState() || {};
      const pools = [];
      for (const k of Object.keys(s)) {
        const v = s[k];
        if (!v || typeof v !== 'object') continue;
        if (Array.isArray(v.list)) pools.push(v.list);
        if (v.info && typeof v.info === 'object') pools.push([v.info]);
      }
      outer: for (const list of pools) {
        for (const it of list) {
          if (it && String(it.male_external_id) === id && it.timezone) { tz = String(it.timezone); break outer; }
        }
      }
    }
    setAttr(html, 'data-ads-tz', tz);
    setAttr(html, 'data-ads-tz-id', tz ? id : null);
  }

  // Траты в открытом чате: сайт пишет цену каждого его сообщения (spend_all_credits), суммируем всю загруженную переписку.
  function tagChatSpend() {
    const html = document.documentElement;
    const cur = store && (store.getState() || {}).currentChat;
    const hist = cur && Array.isArray(cur.history) ? cur.history : [];
    const uid = (cur && cur.info && cur.info.chat_uid) || (hist[0] && hist[0].chat_uid);
    if (!uid || !hist.length) { setAttr(html, 'data-ads-chat-spend', null); return; }
    let sum = 0, matched = 0;
    for (const m of hist) if (m && String(m.chat_uid || uid) === String(uid)) { matched++; sum += +m.spend_all_credits || 0; }
    // Сразу после смены чата история может быть ещё от прошлого: тогда ничего не сообщаем, чтобы не затереть сумму нулём.
    if (!matched) { setAttr(html, 'data-ads-chat-spend', null); return; }
    setAttr(html, 'data-ads-chat-spend', uid + '|' + Math.round(sum * 100) / 100 + '|' + (cur.isLoadedAll ? 1 : 0));
  }

  function tick() {
    if (!store) store = findStore();
    if (!store) return;
    try { tagCards(); tagHeader(); tagChatSpend(); } catch (e) { /* вёрстка сайта поменялась: просто без меток */ }
  }

  let pending = 0, unsub = null;
  const soon = () => { if (!pending) pending = setTimeout(() => { pending = 0; tick(); }, 250); };
  setInterval(() => {
    tick();
    if (store && !unsub) unsub = store.subscribe(soon);
  }, 1500);
  tick();
})();
