const $ = (id) => document.getElementById(id);
const DEFAULTS = { enabled: true, volume: 80, sound: 'bird', customSound: null, customName: '', desktop: true };

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
  $('enabled').checked = s.enabled;
  $('desktop').checked = s.desktop;
  $('volume').value = s.volume;
  $('volVal').textContent = s.volume + '%';
  document.querySelector(`input[name=sound][value=${s.sound}]`).checked = true;
  $('fileName').textContent = s.customName || 'не выбран';
}

$('enabled').onchange = (e) => chrome.storage.local.set({ enabled: e.target.checked });
$('desktop').onchange = (e) => chrome.storage.local.set({ desktop: e.target.checked });
$('volume').oninput = (e) => {
  $('volVal').textContent = e.target.value + '%';
  chrome.storage.local.set({ volume: Number(e.target.value) });
};
document.querySelectorAll('input[name=sound]').forEach((r) => {
  r.onchange = async () => {
    if (r.value === 'custom') {
      const { customSound } = await chrome.storage.local.get('customSound');
      if (!customSound) { $('file').click(); return; }
    }
    chrome.storage.local.set({ sound: r.value });
  };
});

$('pick').onclick = () => $('file').click();
$('file').onchange = () => {
  const f = $('file').files[0];
  if (!f) return;
  if (f.size > 5 * 1024 * 1024) { alert('Файл больше 5 МБ — выберите покороче.'); return; }
  const reader = new FileReader();
  reader.onload = async () => {
    await chrome.storage.local.set({ customSound: reader.result, customName: f.name, sound: 'custom' });
    load();
  };
  reader.readAsDataURL(f);
};

$('test').onclick = () => chrome.runtime.sendMessage({ type: 'TEST' });

// ---------- DeepSeek ----------
async function loadDeepseek() {
  const s = await chrome.storage.local.get(['dsKey', 'dsModel', 'dsTone', 'dsLang', 'dsAbout', 'myExamples']);
  $('myExamples').value = s.myExamples || '';
  if (s.dsKey) $('dsKey').value = s.dsKey;
  $('dsModel').value = s.dsModel || 'deepseek-chat';
  $('dsTone').value = s.dsTone || '';
  $('dsLang').value = s.dsLang || '';
  $('dsAbout').value = s.dsAbout || '';
}
$('dsModel').onchange = (e) => chrome.storage.local.set({ dsModel: e.target.value });
$('dsTone').onchange = (e) => chrome.storage.local.set({ dsTone: e.target.value.trim() });
$('dsLang').onchange = (e) => chrome.storage.local.set({ dsLang: e.target.value.trim() });
$('dsAbout').onchange = (e) => chrome.storage.local.set({ dsAbout: e.target.value.trim() });
$('myExamples').onchange = (e) => chrome.storage.local.set({ myExamples: e.target.value.trim() });
$('dsSave').onclick = async () => {
  await chrome.storage.local.set({
    dsKey: $('dsKey').value.trim(),
    dsModel: $('dsModel').value,
    dsTone: $('dsTone').value.trim(),
    dsLang: $('dsLang').value.trim(),
    dsAbout: $('dsAbout').value.trim()
  });
  $('dsStatus').textContent = $('dsKey').value.trim() ? '✓ Сохранено' : 'Ключ очищен';
  setTimeout(() => ($('dsStatus').textContent = ''), 2500);
};

// ---------- Telegram ----------
async function loadTelegram() {
  const s = await chrome.storage.local.get(['tgApprove', 'tgAuto', 'tgToken', 'tgChatId', 'tgPilot']);
  $('tgPilot').checked = !!s.tgPilot;
  chrome.storage.local.get('pilotSkipDead').then((x) => { $('pilotSkipDead').checked = !!x.pilotSkipDead; });
  $('pilotSkipDead').onchange = (e) => chrome.storage.local.set({ pilotSkipDead: e.target.checked });
  $('tgApprove').checked = !!s.tgApprove;
  $('tgAuto').checked = !!s.tgAuto;
  if (s.tgToken) $('tgToken').value = s.tgToken;
  if (s.tgChatId) {
    $('tgChatIdInput').value = s.tgChatId;
    $('tgStatus').textContent = '✓ Подключён (chat ' + s.tgChatId + ')';
  }
}
$('tgChatIdInput').onchange = async (e) => {
  const v = e.target.value.trim();
  if (!v) { await chrome.storage.local.remove('tgChatId'); $('tgStatus').textContent = 'chat_id очищен'; return; }
  if (!/^-?\d{5,}$/.test(v)) { $('tgStatus').textContent = 'chat_id — это только цифры'; return; }
  await chrome.storage.local.set({ tgChatId: Number(v) });
  $('tgStatus').textContent = '✓ chat_id сохранён. Нажми «Тест».';
};
$('tgPilot').onchange = async (e) => {
  const { tgChatId } = await chrome.storage.local.get('tgChatId');
  if (e.target.checked && !tgChatId) {
    e.target.checked = false;
    $('tgStatus').textContent = 'Сначала подключи Telegram (кнопка «Подключить»).';
    return;
  }
  chrome.storage.local.set({ tgPilot: e.target.checked });
};
$('tgApprove').onchange = (e) => chrome.storage.local.set({ tgApprove: e.target.checked });
$('tgAuto').onchange = (e) => chrome.storage.local.set({ tgAuto: e.target.checked });
$('pilotReset').onclick = async () => {
  await chrome.storage.local.remove('pilotRound');
  $('tgStatus').textContent = '✓ Круг сброшен: автопилот снова пройдёт всех.';
};
$('tgToken').onchange = (e) => chrome.storage.local.set({ tgToken: e.target.value.trim() });

$('tgConnect').onclick = async () => {
  $('tgStatus').textContent = '…подключаю';
  const res = await chrome.runtime.sendMessage({ type: 'TG_CONNECT' });
  if (res && res.ok) $('tgChatIdInput').value = res.chatId;
  $('tgStatus').textContent = res && res.ok ? ('✓ Подключён (chat ' + res.chatId + ')') : ('Ошибка: ' + (res ? res.error : 'нет ответа'));
};
$('tgTest').onclick = async () => {
  $('tgStatus').textContent = '…отправляю';
  const res = await chrome.runtime.sendMessage({ type: 'TG_TEST' });
  $('tgStatus').textContent = res && res.ok ? '✓ Отправил тест в Telegram' : ('Ошибка: ' + (res ? res.error : 'нет ответа'));
};

// ---------- Тема ----------
const THEME_ALIAS = { rose: 'violet', gold: 'violet', ocean: 'green', emerald: 'green' };
async function loadTheme() {
  const { adsTheme, adsEffect } = await chrome.storage.local.get(['adsTheme', 'adsEffect']);
  let t = THEME_ALIAS[adsTheme] || adsTheme || 'classic';
  if (!['classic', 'black', 'violet', 'green'].includes(t)) t = 'classic';
  const fx = adsEffect === 'bubbles' ? 'auto' : (adsEffect || 'none');
  document.documentElement.dataset.theme = t; // окно настроек в цветах темы
  document.querySelectorAll('#themes .tile').forEach((b) => b.classList.toggle('on', b.dataset.theme === t));
  document.querySelectorAll('#effects .chip').forEach((b) => b.classList.toggle('on', b.dataset.fx === fx));
}
document.querySelectorAll('#effects .chip').forEach((b) => {
  b.onclick = () => chrome.storage.local.set({ adsEffect: b.dataset.fx });
});
document.querySelectorAll('#themes .tile').forEach((b) => {
  b.onclick = () => chrome.storage.local.set({ adsTheme: b.dataset.theme });
});
chrome.storage.onChanged.addListener((ch) => { if ('adsTheme' in ch || 'adsEffect' in ch) loadTheme(); });

load();
loadDeepseek();
loadTelegram();
loadTheme();

// ---------- Настройка цвета ----------
const TUNE_KEYS = ['bg', 'contrast', 'border', 'text'];
async function loadTune() {
  const { adsTune } = await chrome.storage.local.get('adsTune');
  const tu = adsTune || {};
  document.querySelectorAll('[data-tune]').forEach((inp) => {
    const v = tu[inp.dataset.tune] == null ? 50 : tu[inp.dataset.tune];
    inp.value = v;
    inp.nextElementSibling.textContent = (v - 50 > 0 ? '+' : '') + (v - 50);
  });
}
document.querySelectorAll('[data-tune]').forEach((inp) => {
  inp.oninput = () => {
    inp.nextElementSibling.textContent = (inp.value - 50 > 0 ? '+' : '') + (inp.value - 50);
    const tu = {};
    document.querySelectorAll('[data-tune]').forEach((x) => { tu[x.dataset.tune] = +x.value; });
    chrome.storage.local.set({ adsTune: tu });
  };
});
document.getElementById('tuneReset').onclick = () => chrome.storage.local.set({ adsTune: { bg: 50, contrast: 50, border: 50, text: 50 } }).then(loadTune);
loadTune();
