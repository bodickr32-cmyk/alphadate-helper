// Фоновый service worker: получает сигнал от страницы, играет звук и показывает уведомление.

const DEFAULTS = {
  enabled: true,
  volume: 80,          // 0..100
  sound: 'bird',       // 'bird' (встроенная птичка) или 'custom' (свой файл)
  customSound: null,   // data: URL своего mp3/wav
  desktop: true        // всплывающее уведомление Windows
};

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Звук уведомления о новом сообщении'
    }).finally(() => { creating = null; });
  }
  await creating;
}

async function playSound(s) {
  const msg = { target: 'offscreen', type: 'PLAY', volume: s.volume / 100, custom: s.sound === 'custom' ? s.customSound : null };
  if (chrome.offscreen) {
    try { await ensureOffscreen(); await chrome.runtime.sendMessage(msg); return; } catch (e) { /* ниже играем во вкладке */ }
  }
  // Телефон: фоновой страницы для звука нет, играем прямо во вкладке AlphaDate.
  const tabs = await chrome.tabs.query({ url: ['*://alpha.date/*', '*://*.alpha.date/*'] }).catch(() => []);
  const tab = tabs.find((t) => t.active) || tabs[0];
  if (tab) await chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
}

const notifTabs = new Map(); // id уведомления -> вкладка

// ---------- DeepSeek ----------
// Ключи НЕ хранятся в коде (код лежит на GitHub). Они берутся из настроек расширения
// или из файла config.local.json рядом с расширением. Этот файл не попадает в GitHub и не перезаписывается обновлением.
let LOCAL_CFG = null;
async function localCfg() {
  if (LOCAL_CFG) return LOCAL_CFG;
  try {
    LOCAL_CFG = await (await fetch(chrome.runtime.getURL('config.local.json'), { cache: 'no-store' })).json();
  } catch (e) { LOCAL_CFG = {}; }
  return LOCAL_CFG;
}
// chat_id из локального файла подставляем один раз, если в настройках его ещё нет.
localCfg().then(async (c) => {
  if (!c.telegramChatId) return;
  const { tgChatId } = await chrome.storage.local.get('tgChatId');
  if (!tgChatId) await chrome.storage.local.set({ tgChatId: Number(c.telegramChatId) || c.telegramChatId });
});

// Стратегия для «красных» бесплатников: их нельзя спугнуть, задача увлечь и довести до пополнения.
const FREE_STRATEGY =
  ' ВАЖНО: это «красный» бесплатник, мужчина, которому дали бесплатные кредиты, чтобы он осмотрелся. ' +
  'Отнесись к нему серьёзно, твоя цель, по-настоящему увлечь его за эти сообщения, чтобы он захотел остаться и пополнить счёт. ' +
  'Веди живое, интересное общение: поднимай интересные темы, рассказывай короткие истории из жизни (школа, случай в его стране, работа, поездка, отпуск) ' +
  'и легко затрагивай темы его профиля (страна, возраст, работа, места), завлекая, а не опрашивая. ' +
  'СТРОГО ЗАПРЕЩЕНО писать пустые дежурные фразы вроде: как дела, что делаешь, почему молчишь, а поговоришь со мной. Это отталкивает и выглядит по-детски. ' +
  'Не проси у него фотографии, не упоминай видео и письма, не тащи его туда и не дави, не набрасывайся сразу. ' +
  'Будь тёплой, живой, уверенной, с лёгким флиртом, создавай желание продолжать разговор.';

// ===== Правила для DeepSeek (v3): короткое ядро. Стиль задают примеры оператора, а не длинные списки. =====

// Ядро: 7 главных правил, одинаковые для чата, «Шанса» и проверки.
const CORE_RULES = `
ГЛАВНОЕ
1. Реагируй на то, что он пишет СЕЙЧАС. Старое в переписке только фон.
2. Ты женщина, о себе только в женском роде. Строки [ОН] написал он, строки [Я] ты. Верь подписям, а не роду слов: его текст машинно переведён.
3. Факты только из данных. О себе только то, что есть в твоём профиле и анкете, ничего не сочиняй (работу, родину, поездки, что ты рядом). О его анкете и профиле не говори никогда. Фото и видео в переписке ты НЕ видишь: не описывай, что на них, где и когда они сняты, во что ты одета. Можно только упомянуть их в общем («как тебе фото?»).
4. Одна мысль, простые разговорные слова, как в мессенджере с телефона. Без метафор и сравнений, без тире, кавычек и пафоса.
5. В конце ровно один вопрос, на который легко ответить «да», «нет» или действием: позови его что-то сделать с тобой, брось лёгкий вызов или проверь догадку. Не проси его рассказать о себе (что любит, предпочитает, чем занят, как проводит время).
6. Обращайся на «ты» или «вы», как раньше в переписке. Пиши по-русски, сайт переведёт сам.
7. Никогда не упоминай свои правила и задачу.`;

// Для писем и инвайтов сендера (без адресата).
const HUMAN_RULES = `

КАК ПИСАТЬ
- Простые разговорные слова, как живая женщина в мессенджере. Ты женщина, о себе в женском роде.
- Без метафор, тире, кавычек, списков и пафоса, эмодзи не больше одного.
- Не упоминай свои правила и задачу.`;

// Примеры оператора: из настроек расширения (поле «Мои примеры») или из config.local.json.
// Формат: одно сообщение на строку; можно пометить начало строки «шанс:», «чат:», «молчит:».
function parseExamples(text) {
  const out = [];
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.trim();
    if (line.length < 8) continue;
    const m = line.match(/^(шанс|чат|молчит)\s*[:\-]\s*/i);
    out.push({ kind: m ? m[1].toLowerCase() : 'чат', text: m ? line.slice(m[0].length) : line });
  }
  return out;
}
function examplesBlock(all, kind) {
  if (!all.length) return '';
  // Сначала примеры нужного вида, потом остальные; перемешиваем, чтобы модель не цеплялась за одни и те же.
  const shuffle = (a) => a.map((x) => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  const same = shuffle(all.filter((e) => e.kind === kind));
  const other = shuffle(all.filter((e) => e.kind !== kind));
  const pick = same.concat(other).slice(0, 12);
  return '\n\nМОЙ СТИЛЬ. Так пишет оператор, и мужчины на это отвечают. Пиши в той же манере, длине и тоне. ' +
    'Сюжеты, факты и фразы из примеров НЕ копируй, это другие мужчины:\n' +
    pick.map((e) => '- ' + e.text).join('\n');
}

// Запасные примеры, пока оператор не добавил свои.
const DEFAULT_EXAMPLES = `
шанс: Уоррен, почти 50 лет со звуком, я аж зауважала. Если я приду к вам в студию, выгоните меня за то, что я всё трогаю?
шанс: Живёшь у озера, вот это мне нравится. Возьмёшь меня с собой на рыбалку, или я распугаю всю рыбу?
чат: Значит, выходные у тебя заняты рыбалкой. Возьмёшь меня с собой или я буду только мешать?
чат: Ты так серьёзно это сказал, что я улыбнулась. Можно я буду звать тебя своим строгим мужчиной?
молчит: У меня вечер начинается с выбора: ужин или прогулка. Составишь мне компанию хоть на одно из двух?`;

const CHANCE_FORMAT = `

ФОРМАТ ОТВЕТА
Три разных варианта, каждый со своей зацепкой. Верни JSON без пояснений:
{"options": [{"detail": "зацепка", "message": "текст"}, {"detail": "...", "message": "..."}, {"detail": "...", "message": "..."}], "best": номер лучшего с нуля}`;

const FORMAT_RULE = `

ФОРМАТ ОТВЕТА
Верни JSON без пояснений: {"message": "текст сообщения"}`;

// Убрать признаки нейросети из готового текста.
function sanitize(text) {
  let t = text || '';
  t = t.replace(/^["'«»`*]+|["'«»`*]+$/g, '').trim();   // обрамляющие кавычки/звёздочки
  t = t.replace(/\s*[—–−]\s*/g, ', ');                   // любые тире -> запятая
  t = t.replace(/\*\*(.*?)\*\*/g, '$1').replace(/\*(.*?)\*/g, '$1'); // markdown
  t = t.replace(/`+/g, '');                              // код-кавычки
  t = t.replace(/^[\s]*[-*•]\s+/gm, '');                 // маркеры списков
  t = t.replace(/«([^»]*)»/g, '$1').replace(/"([^"]*)"/g, '$1'); // внутренние кавычки
  t = t.replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ');  // двойные запятые/пробелы
  t = t.replace(/\s+([,.!?…])/g, '$1');                  // пробел перед знаком
  // типичные «нейросетевые» зачины в начале сообщения
  t = t.replace(/^(знаешь|честно говоря|признаюсь|должна признаться|ох|ах|хм+)[,!.…]*\s+/i, '');
  // служебные подписи вроде [Я · Светлана] / [ОН] / Я: в начале или внутри
  t = t.replace(/\[(?:Я|ОН)(?:\s*·[^\]]*)?\]\s*/gi, '').replace(/^(?:Я|Ответ|Сообщение)\s*:\s*/i, '');
  t = t.trim();
  if (t) t = t[0].toUpperCase() + t.slice(1);
  return t;
}

// Профиль мужчины со страницы /profile-man (хобби, профессия, самоописание, кого ищет).
function profileBlock(p) {
  return p ? ('Его профиль на сайте (это факты о нём, опирайся на них):\n' + p + '\n') : '';
}

// Твоя анкета (женщины): единственный источник фактов о себе.
function selfBlock(p) {
  return p ? ('Твоя анкета на сайте (факты о тебе; о себе говори ТОЛЬКО это):\n' + p + '\n') : '';
}

function manLine(man) {
  if (!man || !man.name) return '';
  return 'Мужчина (ему пишем): ' + man.name + (man.city ? ', город ' + man.city : '') + '.';
}
function womanLine(woman, about) {
  let s = '';
  if (woman && woman.name) s += 'Твой профиль (от чьего лица пишешь): ' + woman.name + (woman.city ? ', ' + woman.city : '') + '. ';
  if (about) s += 'О себе: ' + about;
  return s.trim();
}

// ===================== «Мозги»: разбор → ответ → проверка =====================
// Шаг 1. Разбор переписки: спокойно (низкая температура) понять ситуацию, прежде чем писать.
const ANALYST_SYS = `Ты внимательный аналитик переписки на сайте знакомств. Женщина ([Я]) переписывается с мужчиной ([ОН]).
Его сообщения машинно переведены, род и лицо в них путаются: верь подписям [ОН]/[Я], а не роду слов.
Прочитай всё и разберись в ситуации. Ничего не выдумывай: только то, что есть в данных.
Верни JSON:
{
 "last_writer": "он" или "я",
 "his_now": "о чём он сейчас, по ЕГО ПОСЛЕДНИМ сообщениям, 1–2 предложения",
 "his_mood": "его настроение, 1–3 слова",
 "must_answer": "его вопрос, просьба или претензия, на которые ещё не ответили, или пустая строка",
 "address": "ты" или "вы" (как она обращалась к нему раньше),
 "facts_him": ["короткие факты о нём из анкеты и переписки"],
 "facts_me": ["факты о ней: только из её профиля (город), анкеты, «О себе» и того, что она уже писала; если родины нет в данных, так и напиши: родина неизвестна"],
 "my_recent_questions": ["вопросы, которые она уже задавала в этой переписке"],
 "avoid": ["чего не писать: уже сказанное, закрытые старые темы, обещания, которых нельзя выполнить"],
 "plan": "одна линия ответа: на что именно реагируем и каким вопросом заканчиваем (вопрос не из my_recent_questions)"
}`;

// Шаг 3. Проверка черновика строгим редактором.
const JUDGE_SYS = `Ты строгий редактор. Женщина пишет мужчине на сайте знакомств, по-русски (сайт переведёт сам).
Проверь черновик по контексту, разбору и правилам ниже.
` + CORE_RULES + `

Исправляй только настоящие нарушения этих правил. Флирт, игривость и манеру сохраняй, текст не делай суше и длиннее.
Если всё хорошо, ok = true. Иначе ok = false и в fixed исправленный вариант: тот же смысл, примерно та же длина.
Верни JSON: {"ok": true или false, "issues": ["кратко, что не так"], "fixed": "исправленный текст или пустая строка"}`;

// Длина ответа подстраивается под него: на короткое коротко, на длинное и эмоциональное подробнее.
function lengthRule(hisLen) {
  if (hisLen > 350) return 'Длина: он пишет много и с чувством, ответь тепло и развёрнуто, 3–5 предложений.';
  if (hisLen > 150) return 'Длина: 2–3 предложения.';
  return 'Длина: коротко, 1–2 предложения и вопрос, до 160 символов.';
}
function maxLenFor(hisLen) {
  return hisLen > 350 ? 520 : hisLen > 150 ? 330 : 210;
}

async function deepseek(req) {
  const { dsKey, dsModel, dsTone, dsLang, dsAbout, myExamples } = await chrome.storage.local.get(
    ['dsKey', 'dsModel', 'dsTone', 'dsLang', 'dsAbout', 'myExamples']
  );
  const cfgEx = (await localCfg()).examples;
  const userExamples = parseExamples((myExamples || '') + '\n' + (Array.isArray(cfgEx) ? cfgEx.join('\n') : (cfgEx || '')));
  const examples = userExamples.length ? userExamples : parseExamples(DEFAULT_EXAMPLES);
  const apiKey = (dsKey && dsKey.trim()) || (await localCfg()).deepseekKey;
  if (!apiKey) throw new Error('Не задан ключ DeepSeek: впишите его в настройках расширения.');

  const tone = dsTone || 'тёплый, лёгкий флирт, живой и человечный';
  const lang = dsLang || 'русский'; // пишем в русское поле, сайт сам переводит
  const mode = req.mode || 'chat';
  const freeRule = req.free ? FREE_STRATEGY : '';
  // Местное время мужчины (часовой пояс из данных сайта): чтобы не желать доброго утра, когда у него ночь.
  const mt = req.manTime;
  const timeRule = mt && mt.hm ? ' У НЕГО сейчас ' + mt.hm + ' (' + mt.part + ', ' + mt.day + ') по его местному времени. Учитывай это естественно: приветствие и пожелания под его время суток (не «доброе утро» вечером), ночью можно мягко заметить, что у него уже поздно. Время цифрами не называй и не говори, откуда его знаешь.' : '';
  const instruction = req.instruction ? ' Особое пожелание оператора: ' + req.instruction : '';

  let sys, user;
  let maxTokens = 400;
  let json = false; // чат и «Шанс»: модель сначала коротко разбирает ситуацию, потом пишет
  if (mode === 'sender_invite') {
    // Инвайт для авторассылки (сендер): один текст на многих разных мужчин, без конкретного адресата.
    sys =
      'Ты женщина на сайте знакомств и пишешь короткий инвайт для авторассылки, его увидят много разных мужчин. ' +
      'Задача, максимально зацепить и вызвать желание ответить: тепло, уверенно, с лёгким флиртом и интригой, ' +
      'намекни, что ты тут недавно и ищешь настоящее общение. Без обращения по имени (адресат неизвестен). ' +
      'Заканчивай РОВНО ОДНИМ интересным открытым вопросом, на который хочется ответить. ' +
      'Последнее предложение должно быть прямым вопросом и заканчиваться знаком вопроса «?». ' +
      '2–4 предложения, без шаблонов и клише, без кавычек, без пояснений, не больше одного эмодзи. ' +
      'Тон: ' + tone + '. Язык: ' + lang + '.' + HUMAN_RULES + instruction;
    user =
      (dsAbout ? ('О тебе: ' + dsAbout + '\n') : '') +
      'Напиши текст инвайта для рассылки.';
  } else if (mode === 'sender_letter') {
    // Письмо для авторассылки: развёрнутая история о себе, минимум 300 символов, с вопросом в конце.
    maxTokens = 900;
    sys =
      'Ты женщина на сайте знакомств и пишешь тёплое личное письмо о себе для авторассылки, его прочитают разные мужчины. ' +
      'Расскажи живо и по-человечески о себе: характер, чем живёшь, что любишь, какие отношения и какого мужчину ищешь, ' +
      'добавь немного искренности и лёгкой интриги, чтобы захотелось ответить. Без обращения по имени (адресат неизвестен). ' +
      'Объём ОБЯЗАТЕЛЬНО не меньше 300 символов, 4–7 предложений. ' +
      'Заканчивай РОВНО ОДНИМ открытым вопросом к мужчине, прямым вопросом со знаком «?» в конце. ' +
      'Без шаблонов и клише, без кавычек, без пояснений, не больше одного эмодзи. ' +
      'Тон: ' + tone + '. Язык: ' + lang + '.' + HUMAN_RULES + instruction;
    user =
      (dsAbout ? ('О тебе: ' + dsAbout + '\n') : '') +
      'Напиши письмо о себе, минимум 300 символов, с вопросом в конце.';
  } else if (mode === 'chance') {
    // Первое сообщение мужчине по его анкете.
    json = true;
    maxTokens = 700;
    const { recentInvites: ri } = await chrome.storage.local.get('recentInvites');
    var recentInvites = Array.isArray(ri) ? ri.slice(-8) : [];
    sys =
      'Ты пишешь от лица женщины на сайте знакомств ПЕРВОЕ сообщение мужчине. Цель: чтобы ему захотелось ответить.\n' +
      CORE_RULES + `

СЕЙЧАС
- Возьми из его анкеты одну живую деталь (работа, хобби, что пишет о себе) и отреагируй на неё как живая женщина, не пересказывая анкету. Если анкеты нет, зацепись за имя, город или начни с игривой фразы о вас двоих.
- Вопрос в конце про него или про вас двоих, не напрашивайся на комплимент. О своих хобби пока не рассказывай.
- 2–3 коротких предложения, до 200 символов. На «вы», если не видно другого.` +
      examplesBlock(examples, 'шанс') + CHANCE_FORMAT +
      '\n\nТон: ' + tone + '.' + freeRule + timeRule + instruction;
    user =
      manLine(req.man) + '\n' +
      womanLine(req.woman, dsAbout) + '\n' +
      profileBlock(req.profile) +
      (req.transcript ? ('Уже было сказано:\n' + req.transcript + '\n') : 'Переписки ещё нет.\n') +
      (recentInvites.length ? '\nТвои недавние первые сообщения другим мужчинам, их фразы и вопросы не повторяй:\n' + recentInvites.map((t) => '- ' + t).join('\n') + '\n' : '') +
      'Напиши первое сообщение.';
  } else {
    // Ответ в переписке.
    json = true;
    const followUp = req.lastRole === 'me';        // последнее сообщение наше, он молчит
    const hisLen = (req.lastMan || '').length;
    const neverWrote = followUp && !req.lastMan;   // он вообще ни разу не писал
    // После его последнего сообщения ты уже написала 2+ раз: его старое сообщение закрыто.
    const moved = followUp && !neverWrote && (req.mineAfter || 0) >= 2;
    const situation = neverWrote
      ? 'Он ещё ни разу тебе не ответил. Напиши второе сообщение с новым лёгким поводом. Не здоровайся заново и не упоминай, что он молчит.'
      : moved
      ? 'Последние ' + req.mineAfter + ' сообщения твои, он молчит. Его последнее сообщение старое, на него НЕ отвечай. Продолжи тему своего последнего сообщения или дай новый лёгкий повод. Не упоминай, что он молчит.'
      : followUp
      ? 'Последнее сообщение твоё, он молчит. Если в его последнем сообщении была просьба, обида или вопрос, на которые ты не ответила, коротко ответь на это. Иначе дай новый лёгкий повод. На свой же вопрос не отвечай, о его молчании ни слова.'
      : 'Последним написал он. Ответь на его последние сообщения: если он что-то спросил, сначала ответь на это.';
    const FOLLOW_RULE = followUp ? '\nВДОГОНКУ: он ещё ничего не ответил на твоё последнее сообщение. Пиши так, будто просто продолжаешь свою мысль. ' +
      'Нельзя: реагировать на своё сообщение, как будто он ответил (начинать с «хорошо», «ладно», «окей», «ну что»); извиняться или сдавать назад («поспешила», «слишком», «напугала», «забудь»); ' +
      'торопить его или просить ответить («ответишь?», «скажи», «жду ответа»); задавать тот же вопрос другими словами; резко прыгать на постороннюю тему. ' +
      'Нужно: в том же настроении и на ту же тему добавь ОДНУ новую деталь (что ты сейчас делаешь, чувствуешь или представляешь) и закончи коротким новым вопросом.' : '';
    const mediaLast = followUp && /^\((?:ты отправила) (?:фото|видео)/.test(req.lastMine || '');
    const MEDIA_RULE = mediaLast ? '\nТВОЁ ПОСЛЕДНЕЕ СООБЩЕНИЕ, ФОТО ИЛИ ВИДЕО. Ты не знаешь, что на нём. Ни слова о самом снимке: где, когда, как он сделан, что на нём, во что ты одета, почему выбрала. ' +
      'Напиши короткую игривую фразу вдогонку про его реакцию или про вас двоих (например: «Надеюсь, не слишком отвлекла тебя от дел. Угадала, что понравится?»).' : '';
    const examplesKind = followUp ? 'молчит' : 'чат';
    sys =
      'Ты пишешь от лица женщины на сайте знакомств и ведёшь переписку с мужчиной. Напиши ОДНО следующее сообщение.\n' +
      CORE_RULES + '\n\nСЕЙЧАС\n' + situation + FOLLOW_RULE + MEDIA_RULE + '\n' + lengthRule(followUp ? 0 : hisLen) +
      examplesBlock(examples, examplesKind) + FORMAT_RULE +
      '\n\nТон: ' + tone + '.' + freeRule + timeRule + instruction;
    user =
      manLine(req.man) + '\n' +
      womanLine(req.woman, dsAbout) + '\n' +
      profileBlock(req.profile) +
      selfBlock(req.womanProfile) +
      'Переписка (старые сверху):\n' + (req.transcript || '') + '\n\n' +
      (req.lastMan && !moved ? 'ЕГО ПОСЛЕДНИЕ СООБЩЕНИЯ:\n' + req.lastMan + '\n' : '') +
      (followUp ? 'Твоё последнее сообщение: ' + (req.lastMine || '') + '\n' : '') +
      'Напиши следующее сообщение.';
  }

  // Вызов с JSON-ответом и своей температурой (для разбора и проверки).
  async function callJSON(system, userText, temperature, tokens) {
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({
        model: dsModel || 'deepseek-chat',
        temperature,
        max_tokens: tokens || 700,
        messages: [{ role: 'system', content: system }, { role: 'user', content: userText }],
        response_format: { type: 'json_object' }
      })
    });
    if (!resp.ok) throw new Error('DeepSeek ' + resp.status);
    const data = await resp.json();
    const out = data?.choices?.[0]?.message?.content || '';
    return JSON.parse(out.replace(/^```(json)?|```$/g, '').trim());
  }

  // Шаг 1: разбор переписки (только для ответа в чате).
  let brief = null;
  if (json && mode !== 'chance') {
    try {
      brief = await callJSON(ANALYST_SYS,
        (req.lastRole === 'me' && !req.lastMan
          ? 'ВАЖНО: он ещё ни разу не ответил, все сообщения в переписке её. must_answer пустой, his_now = «ещё не отвечал», plan: продолжить её последнюю тему одной новой деталью, без извинений, без смены темы, без повтора её вопроса.\n\n'
          : req.lastRole === 'me' && (req.mineAfter || 0) >= 2
          ? 'ВАЖНО: после его последнего сообщения она уже написала ' + req.mineAfter + ' сообщения, его старое сообщение закрыто: must_answer пустой, his_now = «молчит», plan продолжает её последнюю тему.\n\n'
          : '') + user, 0.2, 800);
      user =
        'РАЗБОР СИТУАЦИИ (сделан заранее, опирайся на него, особенно на his_now, must_answer и plan):\n' +
        JSON.stringify(brief, null, 1) + '\n\n' + user;
    } catch (e) { brief = null; /* без разбора тоже ответим */ }
  }

  async function callLLM(messages) {
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({
        model: dsModel || 'deepseek-chat',
        // Письмам нужна фантазия, переписке точность: при 1.3 модель начинала нести абсурд и опечатки.
        temperature: json ? 1.0 : 1.3,
        max_tokens: maxTokens,
        messages,
        ...(json ? { response_format: { type: 'json_object' } } : {})
      })
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => '');
      throw new Error('DeepSeek ' + resp.status + ': ' + t.slice(0, 200));
    }
    const data = await resp.json();
    const out = data?.choices?.[0]?.message?.content?.trim();
    if (!out) throw new Error('Пустой ответ от DeepSeek');
    if (json) {
      // Берём только сам текст сообщения из разбора.
      try {
        const o = JSON.parse(out.replace(/^```(json)?|```$/g, '').trim());
        if (o && Array.isArray(o.options) && o.options.length) {
          const opts = o.options.map((x) => sanitize(typeof x === 'string' ? x : (x && x.message) || '')).filter(Boolean);
          if (opts.length) {
            const pick = Number.isInteger(o.best) && opts[o.best] ? o.best : 0;
            lastOptions = lastOptions.concat(opts);
            return opts[pick];
          }
        }
        if (o && typeof o.message === 'string' && o.message.trim()) return sanitize(o.message);
      } catch (e) { /* модель ответила не JSON — ниже попробуем вытащить текст */ }
      const m = out.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (m) return sanitize(JSON.parse('"' + m[1] + '"'));
    }
    return sanitize(out); // убрать тире, markdown и прочие признаки нейросети
  }

  let lastOptions = []; // все варианты «Шанса» из всех попыток
  let text = await callLLM([{ role: 'system', content: sys }, { role: 'user', content: user }]);

  // Плохо, если нет вопроса или если он просит «рассказать/описать/поделиться» (интервью).
  const asksToTell = (s) => /расскаж|поделис|опиши|о себе|пар\S* слов|tell me|tell me about/i.test(s);
  const isChat = !['sender_invite', 'sender_letter', 'chance'].includes(mode);
  const isShort = isChat || mode === 'chance'; // короткие форматы: чат и инвайт в «Шансе»
  const lenLimit = isChat && req.lastRole !== 'me' ? maxLenFor((req.lastMan || '').length) : 210;
  const tooLong = (s) => isShort && s.length > lenLimit;
  const twoQuestions = (s) => isShort && (s.match(/\?/g) || []).length > 1;
  const maleSelf = (s) => /(?:^|[^а-яё])я\s+(?:бы\s+)?[а-яё]+(?:ал|ил|ел|ял|ул|ался|ился)(?![а-яё])|(?:^|[.!?]\s*)(?:увидел|прочитал|заметил|подумал|решил|понял)(?![а-яё])/i.test(s);
  // Утечка инструкций в текст (модель пересказывает правила).
  const meta = (s) => /одним вопросом|дежурн|да или нет|закрыт\S* вопрос|инвайт|анкет|профил|ваш профил|твой профил|твоём профил|вашем профил|первое сообщение|символ|эмодзи/i.test(s);
  // Вопрос в конце вытягивает из него рассказ о себе («а вы что предпочли бы», «как вы обычно»).
  const lastQuestion = (s) => { const m = s.match(/[^.!?…]*\?[^.!?…]*$/); return m ? m[0] : ''; };
  const infoQuestion = (s) => /(?:^|[^а-яё])(?:вы|ты)\s+(?:бы\s+)?(?:что|как|где|когда|чем|какой|какая|какие|куда|откуда)(?![а-яё])|(?:что|как|где|когда|чем|какой|какая|какие|каким|какую|каком|куда|с кем|сколько)\s+(?:вы|ты|вам|тебе|вас|тебя|у вас|у тебя|ваш\S*|тво\S*)(?![а-яё])|предпоч|любим\S* |(?:ты|вы)\s+любит?\S*|нравится|важн|обычно|расскаж|поделис|опиш|о себе|пар\S* слов|пар\S* строк/i.test(lastQuestion(s));
  const template = (s) => /звучит как|словно|как будто|спорим|держу пари|из тех\b|случайно не|заставля\S* (женщину )?ждать|исчеза|пропада|молчани|молчишь|тишин/i.test(s);
  // Вдогонку: сдала назад, торопит или повторяет свой вопрос.
  const followBad = (s) => isChat && req.lastRole === 'me' && (
    /^(хорошо|ладно|окей|ок|ну что|ну так|итак|прости|извини)(?![а-яё])/i.test(s) ||
    /поспешил|извин|прости|слишком (смел|откровен|рано|быстро|резко)|напугал|забудь|не обижайся|ответишь|жду ответ|скажи[,!. ]|так что скажи/i.test(s) ||
    sameQuestion(s));
  const words = (s) => new Set((s.toLowerCase().match(/[а-яё]{4,}/g) || []).map((w) => w.slice(0, 5)));
  const sameQuestion = (s) => { const a = words(lastQuestion(s)), b = words(req.lastMine || ''); if (a.size < 3) return false; let k = 0; a.forEach((w) => { if (b.has(w)) k++; }); return k / a.size >= 0.5; };
  // Описывает фото или видео, которых модель не видит.
  const hasMedia = /\((?:ты отправила|прислал) (?:фото|видео)/.test(req.transcript || '');
  const photoInvent = (s) => hasMedia && (/сфот\S*|фотографировал\S*|(?:это|этот|моё|мое|своё|свое) (?:фото|снимок|видео)|(?:фото|снимок|снимк|видео)\S*[^.!?]{0,40}(?:сделал|снял|выбрал|утром|вечером|вчера|сегодня|у окна|дома|в горах|на природе|в парке|на пляже)/i.test(s) ||
    /(?:фото|снимок|снимк|кадр|видео)\S*\s+(?:\S+\s+)?(?:сделан|снят|был)|(?:сделан|снят)\S*\s+(?:в|на|под|у)\s|на (?:этом |том |моём |моем )?(?:фото|снимке|видео)\s+(?:я|ты|мы|видно|там)/i.test(s));
  const russian = !/англ|english/i.test(lang);
  const latin = (s) => russian && /[A-Za-z]{3,}/.test(s); // английский текст вместо русского
  // Штрафные очки: чем меньше, тем лучше. 0 = идеально.
  const problems = (s) =>
    (!s.includes('?') ? 3 : 0) + (!/\?[^?]{0,4}$/.test(s) ? 2 : 0) + (latin(s) ? 3 : 0) + (asksToTell(s) ? 3 : 0) + (infoQuestion(s) ? 3 : 0) +
    (template(s) ? 1 : 0) + (maleSelf(s) ? 3 : 0) + (meta(s) ? 3 : 0) + (twoQuestions(s) ? 1 : 0) + (tooLong(s) ? 1 : 0) + (followBad(s) ? 3 : 0) + (photoInvent(s) ? 3 : 0);

  // До двух переделок, оставляем лучший вариант.
  let best = text;
  let bestScore = problems(text);
  const pickFromOptions = () => {
    for (const t of lastOptions) {
      const sc = problems(t);
      if (sc < bestScore) { best = t; bestScore = sc; }
    }
  };
  pickFromOptions();
  const hard = sys + '\n\nПрошлый вариант нарушил правила. Перечитай ГЛАВНОЕ, особенно 2, 3 и 5: по-русски, в женском роде, ' +
    'в конце один вопрос со знаком «?», без просьб рассказать о себе.' +
    (isShort ? ' Не длиннее ' + (lenLimit - 10) + ' символов.' : '');
  for (let attempt = 0; attempt < 2 && bestScore > 0; attempt++) {
    try {
      const t2 = await callLLM([{ role: 'system', content: hard }, { role: 'user', content: user }]);
      const sc = problems(t2);
      if (sc < bestScore || (sc === bestScore && t2.length < best.length)) { best = t2; bestScore = sc; }
      pickFromOptions();
    } catch (e) { break; }
  }
  // Шаг 3: строгая проверка и исправление (чат и «Шанс»).
  if (json && best) {
    try {
      const verdict = await callJSON(JUDGE_SYS,
        'КОНТЕКСТ:\n' + user + '\n\n' +
        (brief ? 'РАЗБОР: ' + JSON.stringify(brief) + '\n\n' : '') +
        (hasMedia ? 'В переписке есть фото или видео, их никто не видит. Ошибка, если черновик описывает, что на них, где или когда они сняты.\n\n' : '') +
        (isChat && req.lastRole === 'me' ? 'Это сообщение ВДОГОНКУ: он ещё не ответил на её последнее. Ошибка, если текст начинается с «хорошо/ладно/ну что», извиняется, сдаёт назад, торопит его, повторяет её прошлый вопрос или прыгает на постороннюю тему.\n\n' : '') +
        (mode === 'chance' ? 'Это ПЕРВОЕ сообщение мужчине по его анкете, вопрос в конце должен быть таким, чтобы можно было ответить «да» или «нет».\n\n' : '') +
        'ЧЕРНОВИК:\n' + best, 0.2, 600);
      if (verdict && verdict.ok === false && typeof verdict.fixed === 'string' && verdict.fixed.trim()) {
        const fixed = sanitize(verdict.fixed);
        if (problems(fixed) <= bestScore) { best = fixed; bestScore = problems(fixed); }
      }
    } catch (e) { /* проверка не удалась — отдаём лучший вариант как есть */ }
  }

  // Шаг 4: если вопрос в конце всё ещё вытягивает рассказ о нём или есть упоминание профиля, чиним только это.
  if (json && best && (infoQuestion(best) || meta(best) || !/\?[^?]{0,4}$/.test(best))) {
    try {
      const fx = await callJSON(
        'Ты редактор. В сообщении женщины мужчине на сайте знакомств замени ТОЛЬКО то, что нужно, остальное оставь слово в слово.\n' +
        '1) Последний вопрос должен звать его что-то сделать с ней, бросать лёгкий вызов или проверять догадку, и на него можно ответить «да» или «нет» (например: Составишь компанию? Возьмёшь меня с собой? Угадала? Рискнёшь?). ' +
        'Нельзя спрашивать, где он, что он любит, предпочитает, чем занят, как проводит время, что ему важно.\n' +
        '2) Убери любые упоминания его профиля или анкеты.\n' +
        'Сохрани «ты» или «вы» как в тексте, женский род, по-русски. Верни JSON: {"message": "исправленный текст"}',
        'СООБЩЕНИЕ:\n' + best, 0.7, 300);
      const t = fx && typeof fx.message === 'string' ? sanitize(fx.message) : '';
      if (t && problems(t) < bestScore) { best = t; bestScore = problems(t); }
    } catch (e) { /* оставляем как есть */ }
  }

  // Запоминаем инвайт, чтобы следующие не повторяли его.
  if (mode === 'chance' && best) {
    const { recentInvites: ri2 } = await chrome.storage.local.get('recentInvites');
    const list = (Array.isArray(ri2) ? ri2 : []).concat(best).slice(-12);
    await chrome.storage.local.set({ recentInvites: list });
  }
  return best;
}

// ---------- Telegram ----------

async function tgGetToken() {
  const { tgToken } = await chrome.storage.local.get('tgToken');
  const t = (tgToken && tgToken.trim()) || (await localCfg()).telegramToken;
  if (!t) throw new Error('Не задан токен Telegram-бота: впишите его в настройках расширения.');
  return t;
}
async function tgGetChatId() {
  const { tgChatId } = await chrome.storage.local.get('tgChatId');
  return tgChatId || null;
}
async function tgCall(method, params) {
  const token = await tgGetToken();
  const resp = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params || {})
  });
  const data = await resp.json().catch(() => ({ ok: false, description: 'bad json' }));
  if (!data.ok) throw new Error('Telegram: ' + (data.description || resp.status));
  return data.result;
}

// Подключение: берём chat_id из последнего сообщения боту (после /start), не сдвигая offset.
async function tgConnect() {
  const updates = await tgCall('getUpdates', { timeout: 0 });
  let chatId = null;
  for (const u of updates) {
    const m = u.message || u.edited_message || (u.callback_query && u.callback_query.message);
    if (m && m.chat && m.chat.id) chatId = m.chat.id;
  }
  if (!chatId) throw new Error('Не вижу сообщений боту. Обнови расширение, отправь боту /start ещё раз и сразу нажми «Подключить». Или впиши свой chat_id в поле выше.');
  await chrome.storage.local.set({ tgChatId: chatId });
  return chatId;
}

// Отправить черновик на подтверждение с кнопками. Если есть скриншот — шлём фото с подписью.
async function tgSendApproval(text, who, photoDataUrl, photoNote) {
  const chatId = await tgGetChatId();
  if (!chatId) throw new Error('Telegram не подключён (нажмите «Подключить» в настройках).');
  const token = await tgGetToken();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const head = who ? ('💬 ' + who + '\n\n') : '';
  const caption = (head + text + '\n\nОтправить это сообщение?').slice(0, 1000);
  const keyboard = {
    inline_keyboard: [
      [{ text: '✅ Отправить', callback_data: 'ok:' + id }, { text: '🔄 Другой', callback_data: 're:' + id }],
      [{ text: '❌ Нет', callback_data: 'no:' + id }]
    ]
  };

  if (photoDataUrl) {
    const blob = await (await fetch(photoDataUrl)).blob();
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', caption);
    fd.append('reply_markup', JSON.stringify(keyboard));
    fd.append('photo', blob, 'chat.jpg');
    const resp = await fetch('https://api.telegram.org/bot' + token + '/sendPhoto', { method: 'POST', body: fd });
    const data = await resp.json().catch(() => ({ ok: false }));
    if (data.ok) return { id, messageId: data.result.message_id, chatId, photo: true };
    photoNote = 'Telegram не принял фото: ' + (data.description || '');
  }

  const msg = await tgCall('sendMessage', {
    chat_id: chatId,
    text: caption + (photoNote ? '\n\n(без скрина: ' + photoNote + ')' : ''),
    reply_markup: keyboard
  });
  return { id, messageId: msg.message_id, chatId, photo: false };
}

// Захват автопилота строго по очереди: иначе несколько вкладок одновременно видят «свободно» и запускают его все.
let pilotLock = Promise.resolve();
function withPilotLock(fn) {
  const p = pilotLock.then(fn, fn);
  pilotLock = p.catch(() => {});
  return p;
}

async function tabAlive(tabId) {
  try { await chrome.tabs.get(tabId); return true; } catch (e) { return false; }
}

async function tgNotify(text) {
  const chatId = await tgGetChatId();
  if (!chatId) return;
  await tgCall('sendMessage', { chat_id: chatId, text });
}

// Опрос нажатий кнопок. Возвращает список решений оператора.
async function tgPoll() {
  const { tgOffset, tgChatId } = await chrome.storage.local.get(['tgOffset', 'tgChatId']);
  // Пока бот не подключён, не трогаем очередь: иначе съедим /start, по которому ищется твой chat_id.
  if (!tgChatId) return [];
  const updates = await tgCall('getUpdates', {
    offset: tgOffset || 0, timeout: 0, allowed_updates: ['callback_query', 'message']
  });
  const decisions = [];
  let newOffset = tgOffset || 0;
  for (const u of updates) {
    newOffset = u.update_id + 1;

    // Команды управления автопилотом — только из твоего чата.
    if (u.message && u.message.text && tgChatId && String(u.message.chat.id) === String(tgChatId)) {
      const cmd = u.message.text.trim().toLowerCase();
      if (cmd.startsWith('/go')) decisions.push({ action: 'pilot_on' });
      else if (cmd.startsWith('/stop')) decisions.push({ action: 'pilot_off' });
      else if (cmd.startsWith('/status')) decisions.push({ action: 'pilot_status' });
      continue;
    }

    const cq = u.callback_query;
    if (!cq || !cq.data) continue;
    // Кнопки принимаем только из твоего чата.
    if (tgChatId && cq.message && String(cq.message.chat.id) !== String(tgChatId)) continue;
    const [action, id] = cq.data.split(':');
    const label = action === 'ok' ? '✅ Отправлено' : action === 're' ? '🔄 Новый вариант' : '❌ Отменено';
    try { await tgCall('answerCallbackQuery', { callback_query_id: cq.id, text: label }); } catch (e) {}
    if (cq.message) {
      try {
        await tgCall('editMessageText', {
          chat_id: cq.message.chat.id, message_id: cq.message.message_id,
          text: (cq.message.text || '') + '\n\n— ' + label
        });
      } catch (e) {}
    }
    decisions.push({ id, action });
  }
  if (newOffset !== (tgOffset || 0)) await chrome.storage.local.set({ tgOffset: newOffset });
  return decisions;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return; // это сообщение не нам
  if (/^TEAM_/.test(msg.type || '')) return; // чат команды отвечает своим обработчиком ниже

  if (msg.type === 'DEEPSEEK') {
    deepseek(msg)
      .then((text) => sendResponse({ ok: true, text }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true; // ответ придёт асинхронно
  }

  if (msg.type === 'TG_CONNECT') {
    tgConnect().then((chatId) => sendResponse({ ok: true, chatId }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'TG_TEST') {
    tgNotify('AlphaDate бот на связи ✅').then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'TG_APPROVAL') {
    (async () => {
      let photo = null;
      let photoNote = '';
      try {
        // Скрин только если вкладка AlphaDate сейчас видна, иначе попадёт чужая вкладка.
        const tab = sender.tab ? await chrome.tabs.get(sender.tab.id) : null;
        if (!tab) photoNote = 'не нашёл вкладку';
        else if (!tab.active) photoNote = 'вкладка AlphaDate не открыта впереди в своём окне';
        else photo = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 });
      } catch (e) { photoNote = String(e.message || e).slice(0, 120); }
      const r = await tgSendApproval(msg.text || '', msg.who || '', photo, photoNote);
      // Ответ на эти кнопки придёт той вкладке, которая спросила.
      if (sender.tab) await chrome.storage.session.set({ tgLeader: sender.tab.id });
      sendResponse({ ok: true, ...r });
    })().catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'TG_POLL') {
    (async () => {
      // Опрашивает только одна вкладка («ведущая»), иначе вкладки отнимают друг у друга нажатия кнопок.
      const me = sender.tab ? sender.tab.id : null;
      const { tgLeader } = await chrome.storage.session.get('tgLeader');
      if (tgLeader && tgLeader !== me && (await tabAlive(tgLeader))) return sendResponse({ ok: true, decisions: [] });
      if (tgLeader !== me) await chrome.storage.session.set({ tgLeader: me });
      const decisions = await tgPoll();
      sendResponse({ ok: true, decisions });
    })().catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'PILOT_CLAIM') {
    withPilotLock(async () => {
      // Автопилот — только в одной вкладке. Она же становится ведущей для опроса Telegram.
      const me = sender.tab ? sender.tab.id : null;
      const { pilotTab } = await chrome.storage.session.get('pilotTab');
      if (pilotTab && pilotTab !== me && (await tabAlive(pilotTab))) return sendResponse({ ok: false });
      await chrome.storage.session.set({ pilotTab: me, tgLeader: me });
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'PILOT_RELEASE') {
    (async () => {
      const me = sender.tab ? sender.tab.id : null;
      const { pilotTab } = await chrome.storage.session.get('pilotTab');
      if (pilotTab === me) await chrome.storage.session.remove('pilotTab');
      sendResponse({ ok: true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'TG_NOTIFY') {
    tgNotify(msg.text || '').then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  (async () => {
    const s = await getSettings();

    if (msg.type === 'TEST') {
      await playSound(s);
      return;
    }

    if (msg.type === 'NEW_MESSAGE') {
      if (!s.enabled) return;
      await playSound(s);
      if (s.desktop && chrome.notifications) {
        const id = await chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icon128.png',
          title: 'AlphaDate — новое сообщение',
          message: (msg.text || 'Новое сообщение').slice(0, 200),
          priority: 2,
          silent: true // звук играем свой
        });
        if (sender.tab) notifTabs.set(id, { tabId: sender.tab.id, windowId: sender.tab.windowId });
      }
    }
  })().finally(() => sendResponse && sendResponse(true));
  return true;
});

// Клик по уведомлению — открыть вкладку AlphaDate (на телефоне уведомлений может не быть)
if (chrome.notifications) chrome.notifications.onClicked.addListener(async (id) => {
  const t = notifTabs.get(id);
  if (t) {
    try {
      if (chrome.windows) await chrome.windows.update(t.windowId, { focused: true });
      await chrome.tabs.update(t.tabId, { active: true });
    } catch (e) { /* вкладку уже закрыли */ }
  }
  chrome.notifications.clear(id);
  notifTabs.delete(id);
});
if (chrome.notifications) chrome.notifications.onClosed.addListener((id) => notifTabs.delete(id));


// ===================== Автообновление =====================
// Скрипт обновления (tools/update.ps1) по расписанию кладёт новые файлы в папку расширения.
// Здесь раз в минуту сравниваем версию на диске с загруженной и, если она новее, перезагружаем расширение.
if (chrome.alarms) chrome.alarms.create('ads-update-check', { periodInMinutes: 1 });
if (chrome.alarms) chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'ads-update-check') return;
  try {
    const disk = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    if (disk.version && disk.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch (e) { /* файлы как раз копируются — проверим в следующий раз */ }
});

// После обновления: перезагрузить открытые вкладки AlphaDate (иначе старый код в них отвалится) и сообщить в Telegram.
chrome.runtime.onInstalled.addListener(async (d) => {
  if (d.reason !== 'update') return;
  const v = chrome.runtime.getManifest().version;
  if (d.previousVersion === v) return;
  const tabs = await chrome.tabs.query({ url: ['*://alpha.date/*', '*://*.alpha.date/*'] });
  for (const t of tabs) chrome.tabs.reload(t.id);
  try { await tgNotify('🔄 Расширение обновлено до версии ' + v + (d.previousVersion ? ' (было ' + d.previousVersion + ')' : '')); } catch (e) {}
});

// ===================== Команда: кто онлайн и общий чат (Firebase) =====================
// Вход анонимный, без паролей. Правила базы пускают только вошедших и проверяют каждое поле.
const FB = { key: 'AIzaSyDT1cvuYSzJ06R1aM6RL26bgC0lQqBTHc8', db: 'https://alphadate-helper-default-rtdb.europe-west1.firebasedatabase.app' };
let fbTok = null;
let fbOffset = 0; // сервер минус наши часы
let fbTokWait = null; // один вход на всех: вкладки не создают по своему пользователю
function fbToken(force) {
  if (!fbTokWait) fbTokWait = fbTokenRaw(force).finally(() => { fbTokWait = null; });
  return fbTokWait;
}
async function fbTokenRaw(force) {
  if (!force && fbTok && fbTok.exp > Date.now() + 60000) return fbTok;
  const { fbAuth } = await chrome.storage.local.get('fbAuth');
  let t = null;
  if (fbAuth && fbAuth.refresh) {
    const r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + FB.key, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(fbAuth.refresh)
    });
    if (r.ok) { const d = await r.json(); t = { id: d.id_token, refresh: d.refresh_token, uid: d.user_id, exp: Date.now() + (+d.expires_in) * 1000 }; }
  }
  if (!t) {
    const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + FB.key, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true })
    });
    if (!r.ok) throw new Error('вход в Firebase не удался (' + r.status + ')');
    const d = await r.json();
    t = { id: d.idToken, refresh: d.refreshToken, uid: d.localId, exp: Date.now() + (+d.expiresIn) * 1000 };
  }
  fbTok = t;
  await chrome.storage.local.set({ fbAuth: { refresh: t.refresh, uid: t.uid } });
  return t;
}
async function fbReq(path, opt) {
  for (let i = 0; i < 2; i++) {
    const t = await fbToken(i > 0);
    const r = await fetch(FB.db + path + (path.includes('?') ? '&' : '?') + 'auth=' + encodeURIComponent(t.id), opt);
    if (r.status === 401 && i === 0) continue; // токен устарел: обновить и повторить
    if (!r.ok) throw new Error('Firebase ' + r.status);
    return { uid: t.uid, data: await r.json() };
  }
}
const SV_NOW = { '.sv': 'timestamp' };
const teamNotified = new Set(); // одно уведомление на сообщение, даже если вкладок несколько
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Оператор';

async function teamSync(msg) {
  if (msg.beat) {
    const res = await fbReq('/presence/' + (await fbToken()).uid + '.json', {
      method: 'PUT', body: JSON.stringify({ name: cleanName(msg.beat.name), status: String(msg.beat.status || '').slice(0, 40), v: chrome.runtime.getManifest().version, ts: SV_NOW })
    });
    if (res.data && res.data.ts) fbOffset = res.data.ts - Date.now();
  }
  const pres = await fbReq('/presence.json');
  const now = Date.now() + fbOffset;
  const online = Object.entries(pres.data || {})
    .filter(([, p]) => p && now - p.ts < 100000) // отмечался за последние ~1.5 минуты
    .map(([uid, p]) => ({ uid, name: p.name, status: p.status, v: typeof p.v === 'string' ? p.v.slice(0, 12) : '', me: uid === pres.uid }))
    .sort((a, b) => (b.me - a.me) || a.name.localeCompare(b.name));
  const q = msg.since ? 'orderBy=%22$key%22&startAt=' + encodeURIComponent(JSON.stringify(msg.since)) + '&limitToLast=60'
    : 'orderBy=%22$key%22&limitToLast=40';
  const chat = await fbReq('/chat.json?' + q);
  const msgs = Object.entries(chat.data || {})
    .map(([id, m]) => ({ id, name: m.name, text: m.text, ts: m.ts, me: m.uid === chat.uid }))
    .filter((m) => m.id !== msg.since)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return { online, msgs };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'TEAM_SYNC') {
    teamSync(msg).then((r) => sendResponse({ ok: true, ...r })).catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'TEAM_SEND') {
    (async () => {
      const t = await fbToken();
      const text = String(msg.text || '').trim().slice(0, 500);
      if (!text) throw new Error('пустое сообщение');
      await fbReq('/chat.json', { method: 'POST', body: JSON.stringify({ uid: t.uid, name: cleanName(msg.name), text, ts: SV_NOW }) });
    })().then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'TEAM_NOTIFY') {
    (async () => {
      const fresh = (msg.msgs || []).filter((m) => m && m.id && !teamNotified.has(m.id));
      fresh.forEach((m) => teamNotified.add(m.id));
      if (!fresh.length) return;
      const s = await getSettings();
      await playSound(s);
    })().finally(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'TEAM_LEAVE') {
    (async () => { const t = await fbToken(); await fbReq('/presence/' + t.uid + '.json', { method: 'DELETE' }); })()
      .then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
});
