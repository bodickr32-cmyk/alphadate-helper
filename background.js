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
  await ensureOffscreen();
  await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'PLAY',
    volume: s.volume / 100,
    custom: s.sound === 'custom' ? s.customSound : null
  });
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

// ===== Правила для DeepSeek, собраны по разделам (модель так слушается лучше, чем сплошной простынёй) =====

// Как писать. Действует во всех режимах.
const HUMAN_RULES = `

КАК ПИСАТЬ
- Как живая женщина в мессенджере с телефона: простые разговорные слова, короткие фразы.
- Одна нить: всё сообщение про одну тему, без перескоков с одного на другое.
- Без метафор и сравнений («как будто», «словно», «звучит как»), без пафоса и литературщины.
- Без тире, списков, кавычек, markdown. Эмодзи не больше одного, можно без него.
- Ты женщина: о себе только в женском роде (увидела, рада, смогла).
- Тон уверенный, тёплый, с лёгким флиртом и юмором. Не оправдывайся, не извиняйся, не заискивай.
- Не пересказывай его слова и анкету, не хвали его сообщения.
- Сообщение это просто живая реплика. Никогда не упоминай в нём свои правила и задачу: ни «одним вопросом», ни «не дежурное», ни «да или нет», ни «анкета», ни «инвайт», ни «сообщение».
- Не используй обороты, которые выдают нейросеть: звучит интригующе, как интересно, это так мило, должна признаться, признаюсь, честно говоря, знаешь, не могу не, в этом что-то есть, искра, магия, мурашки, заинтриговал, ты заставляешь меня, в мире где, давай будем честны, это не просто.

ВОПРОС В КОНЦЕ
- Ровно один вопрос, последнее предложение заканчивается знаком «?».
- Вопрос продолжает ту же нить, и на него можно ответить «да» или «нет» либо действием по отношению к тебе.
- Вопрос ЗОВЁТ его что-то сделать с тобой или для тебя, бросает лёгкий вызов или проверяет догадку: «Составишь мне компанию?», «Возьмёшь меня с собой?», «Покажешь?», «Рискнёшь?», «Угадала?», «Пустишь меня?», «Не испугаешься?».
- НЕЛЬЗЯ задавать вопросы, которые вытягивают из него информацию о нём самом: что он предпочитает, любит, делает, думает, как проводит время, с кем, где, какой вариант выбрал бы. Под запретом: «а ты что предпочёл бы», «как ты обычно…», «что тебе нравится», «чем занимаешься», «какой твой любимый…», «с кем тебе веселее», «что для тебя важно», «расскажи», «поделись», «опиши».
- Нельзя заготовки «спорим», «держу пари», «ты из тех, кто», «ты случайно не».`;

// Факты: только из данных. Для адресных режимов (чат, «Шанс»).
const FACTS_RULE = `

ФАКТЫ
- О нём говори только то, что есть в его анкете и в переписке. Не придумывай ему город, работу, где он сейчас.
- О себе говори только то, что есть в твоей анкете и в «О тебе». Не сочиняй себе работу, хобби, события, поездки.
- Твой город и страна только те, что указаны в «Твой профиль». Не называй другие города и страны, не придумывай, откуда ты родом. На «откуда ты» отвечай городом из профиля («живу в …»), без выдуманной родины.
- Если он спрашивает о тебе то, чего нет в данных, ответь игриво и уклончиво, без выдуманной конкретики, и переведи на него.
- Если подходящего факта нет, просто обойдись без него.
- НИКОГДА не говори о его анкете или профиле, их полях и о том, что там пусто, тихо или мало написано. Он не должен понять, что ты что-то читала по шаблону.
- Не называй его возраст цифрами и не шути про возраст.
- Не говори, что ты рядом, неподалёку, в его городе или скоро приедешь: ваши города даны, не выдумывай близость.`;

// Примеры. Только чтобы понять разницу, слова из них не копировать.
const EXAMPLES = `

ПРИМЕРЫ (только чтобы понять разницу, их слова и сюжеты НЕ копируй)
Плохо: «Ваша студия звучит как моя мечта о чашке из глины. Сделаете мне идеальный звук, если я привезу пластилин?» (две темы склеены сравнением, абсурд)
Хорошо: «Почти 50 лет со звуком, я аж зауважала. Если я приду к вам в студию, выгоните меня за то, что я всё трогаю?»
Плохо: «Как интересно! Расскажи, чем ты занимаешься в свободное время?» (штамп и вопрос-анкета)
Плохо: «У меня вечер начинается с выбора: ужин или прогулка. А вы что предпочли бы?» (просит рассказать о себе)
Хорошо: «У меня вечер начинается с выбора: ужин или прогулка. Составите мне компанию хоть на одно из двух?»
Хорошо: «Значит, выходные у тебя заняты рыбалкой. Возьмёшь меня с собой или я буду только мешать?»`;

// «Шанс»: три варианта по разным деталям анкеты, расширение выберет лучший.
const CHANCE_FORMAT = `

ФОРМАТ ОТВЕТА
Напиши ТРИ разных варианта, каждый со своей деталью из анкеты и своим вопросом. Верни JSON без пояснений:
{"options": [{"detail": "какая деталь", "message": "текст"}, {"detail": "...", "message": "..."}, {"detail": "...", "message": "..."}], "best": номер лучшего варианта с нуля}`;

// Как отвечать в чате (ответ в переписке).
const FORMAT_RULE = `

ФОРМАТ ОТВЕТА
Верни JSON без пояснений:
{"his_point": "чего он хочет своим последним сообщением, в 5–10 словах", "thread": "одна нить твоего сообщения", "message": "сам текст сообщения"}`;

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
const JUDGE_SYS = `Ты строгий редактор сообщений на сайте знакомств. Женщина пишет мужчине по-русски (сайт переведёт сам).
Проверь черновик по контексту и разбору. Критерии:
1) Отвечает на то, о чём он пишет СЕЙЧАС (его последние сообщения, his_now, must_answer), а не на старую тему.
2) Написано от лица женщины, в женском роде. Не отвечает за него и не отвечает на свой же вопрос.
3) Нет выдуманных фактов о ней или о нём (сверь с анкетами, facts_him, facts_me). Любая родина, страна, национальность, работа, дети, события её жизни, которых нет в данных, это выдумка: убери её (на «откуда ты» можно ответить только городом из её профиля). Нет выдуманной близости («я рядом», «скоро приеду»).
4) Нет упоминаний его анкеты или профиля (в том числе что там пусто или тихо), правил, «да или нет», «одним вопросом», «инвайт». Нет просьб рассказать, описать, поделиться («расскажешь», «расскажете»).
5) Живой разговорный русский: одна тема, без метафор и сравнений, без тире, без странных и бессмысленных фраз.
6) Заканчивается ровно одним понятным вопросом, и он не повторяет её недавние вопросы.
7) Обращение «ты»/«вы» такое же, как раньше.
8) Вопрос зовёт его что-то сделать с ней или для неё, бросает вызов или проверяет догадку, на него можно ответить «да/нет». Вопрос НЕ вытягивает из него информацию о нём (что предпочитает, любит, делает, как проводит время, с кем, что для него важно, какой вариант выбрал бы).
Исправляй только реальные ошибки по этим пунктам. Игривость, флирт и сцену «мы вдвоём» сохраняй, не делай текст суше. Не пиши «я прочитала в анкете».
Если всё хорошо, ok = true. Если есть проблема, ok = false и в fixed дай исправленный вариант: тот же смысл, примерно та же длина, все критерии соблюдены.
Верни JSON: {"ok": true или false, "issues": ["кратко, что не так"], "fixed": "исправленный текст или пустая строка"}`;

// Длина ответа подстраивается под него: на короткое коротко, на длинное и эмоциональное подробнее.
function lengthRule(hisLen) {
  if (hisLen > 350) return '- Длина: он пишет много и с чувством, ответь так же развёрнуто и тепло: 3–5 предложений, примерно 250–450 символов. В конце один вопрос.';
  if (hisLen > 150) return '- Длина: 2–3 предложения, примерно 150–280 символов. В конце один вопрос.';
  return '- Длина: коротко, как он: 1–2 простых предложения и вопрос, до 160 символов.';
}
function maxLenFor(hisLen) {
  return hisLen > 350 ? 520 : hisLen > 150 ? 330 : 210;
}

async function deepseek(req) {
  const { dsKey, dsModel, dsTone, dsLang, dsAbout } = await chrome.storage.local.get(
    ['dsKey', 'dsModel', 'dsTone', 'dsLang', 'dsAbout']
  );
  const apiKey = (dsKey && dsKey.trim()) || (await localCfg()).deepseekKey;
  if (!apiKey) throw new Error('Не задан ключ DeepSeek: впишите его в настройках расширения.');

  const tone = dsTone || 'тёплый, лёгкий флирт, живой и человечный';
  const lang = dsLang || 'русский'; // пишем в русское поле, сайт сам переводит
  const mode = req.mode || 'chat';
  const freeRule = req.free ? FREE_STRATEGY : '';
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
    // Первый инвайт по профилю мужчины.
    json = true;
    maxTokens = 700;
    const { recentInvites: ri } = await chrome.storage.local.get('recentInvites');
    var recentInvites = Array.isArray(ri) ? ri.slice(-8) : [];
    sys =
      'Ты пишешь от лица женщины на сайте знакомств ПЕРВОЕ сообщение мужчине, которому ещё не писала. ' +
      'Цель одна: чтобы ему захотелось ответить.' +
      `

ЗАДАЧА
- Найди в его анкете ОДНУ живую деталь (работа, хобби, что он пишет о себе, кого ищет) и построй всё сообщение вокруг неё.
- Знак зодиака, рост, цвет глаз и прочие сухие поля бери, только если в анкете больше ничего нет.
- Схема: его имя и эта деталь, сказанная как твоя живая реакция (не пересказ анкеты), затем вопрос, который продолжает эту же нить и зовёт его в сцену вдвоём или в лёгкую игру.
- Вопрос в конце ЗАКРЫТЫЙ: на него можно ответить просто «да» или «нет» (возьмёте меня…? пустите…? покажете…? угадала…?). Так ему проще всего ответить в первый раз.
- Вопрос всегда про него или про вас двоих, но НЕ про тебя и не напрашивается на комплимент («я красивая?», «я тебе нравлюсь?», «понравилось моё фото?»).
- О своих хобби и работе в первом сообщении не рассказывай: это потом, в переписке. Не приписывай себе его занятия.
- Если анкеты нет или в ней пусто, зацепись за его имя или город, либо начни с лёгкой игривой фразы о вас двоих.
- НИКОГДА не говори об анкете, её полях и о том, что там пусто, не заполнено или указано странно («от 0 до 0»). Он не должен понять, что ты что-то читала по шаблону.
- 2–3 коротких предложения, всего до 200 символов. Обращайся на «вы», если в данных нет другого.` +
      HUMAN_RULES + FACTS_RULE + EXAMPLES + CHANCE_FORMAT +
      '\n\nТон: ' + tone + '. Пиши по-русски (' + lang + ').' + freeRule + instruction;
    user =
      manLine(req.man) + '\n' +
      womanLine(req.woman, dsAbout) + '\n' +
      profileBlock(req.profile) +
      (req.transcript ? ('Уже было сказано:\n' + req.transcript + '\n') : 'Переписки ещё нет, это первый контакт.\n') +
      (recentInvites.length ? '\nТвои недавние инвайты другим мужчинам. НЕ повторяй их фразы, обороты и вопросы, придумай по-новому:\n' + recentInvites.map((t) => '- ' + t).join('\n') + '\n' : '') +
      'Напиши инвайт.';
  } else {
    // Ответ в активной переписке.
    json = true;
    const followUp = req.lastRole === 'me';        // последнее сообщение наше, он молчит
    const hisLen = (req.lastMan || '').length;
    const neverWrote = followUp && !req.lastMan;   // он вообще ни разу не писал
    // После его последнего сообщения ты уже написала 2+ раз: его старое сообщение закрыто, разговор ушёл дальше.
    const moved = followUp && !neverWrote && (req.mineAfter || 0) >= 2;
    const task = neverWrote
      ? '- Он тебе ещё НИ РАЗУ не ответил, первое сообщение ты уже отправила.\n' +
        '- Напиши второе короткое сообщение с новым поводом: другая живая деталь из его анкеты. Если анкеты нет, зацепись за его имя, город или начни с лёгкой игривой фразы о вас двоих.\n' +
        '- Не здоровайся и не представляйся заново, не повторяй первое сообщение, ни слова о том, что он молчит.'
      : moved
      ? '- Последние ' + req.mineAfter + ' сообщения в переписке ТВОИ, он на них ещё не ответил. Его последнее сообщение СТАРОЕ, разговор с тех пор ушёл дальше.\n' +
        '- НЕ отвечай на его старое сообщение и НЕ возвращайся к той теме.\n' +
        '- Напиши одно новое короткое сообщение, которое продолжает по смыслу ТВОЁ последнее сообщение (его тему и настроение) или даёт новый лёгкий повод ответить. На свой же вопрос сама не отвечай.\n' +
        '- Не повторяй свои прошлые сообщения. Ни слова о его молчании, никаких «ты где».'
      : followUp
      ? '- Последнее сообщение в переписке ТВОЁ, он ещё не ответил. На свой же вопрос сама не отвечай.\n' +
        '- Посмотри на ЕГО последнее сообщение. Если там была претензия, обида, просьба или вопрос, а твои сообщения после него это проигнорировали, ' +
        'то сейчас главное ответить именно на это: коротко показать, что ты его услышала, тепло и без оправданий. Не обещай того, что нельзя проверить.\n' +
        '- Если ничего такого не было, напиши новое лёгкое сообщение, которое вернёт его в разговор: повод из того, о чём вы уже говорили, или из его анкеты.\n' +
        '- Не повторяй своё прошлое сообщение. Ни слова о его молчании, никаких «ты где».'
      : '- Последним написал ОН, ты отвечаешь ему.\n' +
        '- Отвечай на его ПОСЛЕДНИЕ сообщения (весь блок, они даны отдельно ниже). Пойми, о чём он сейчас: просьба, переживание, вопрос, флирт, шутка, претензия, рассказ о себе, и отреагируй именно на это.\n' +
        '- Старые темы из переписки выше это только фон. НЕ возвращайся к ним (не продолжай давний вопрос или шутку), если он сам о них сейчас не говорит.\n' +
        '- Если он задал вопрос, первым делом коротко и по-человечески ответь на него.\n' +
        '- Зацепись за конкретное слово или факт из его сообщения, а не за общую тему переписки.';
    sys =
      'Ты пишешь от лица женщины на сайте знакомств и ведёшь переписку с мужчиной. Напиши ОДНО следующее сообщение.' +
      `

КАК ЧИТАТЬ ПЕРЕПИСКУ
- Строка [ОН · имя] написана им, строка [Я · имя] написана тобой. Верь подписи, а не роду в тексте: его сообщения машинно переведены, и «ты готов», «с тобой» на деле вопросы к тебе.
- Отвечаешь ты только на его реплики. Свои реплики [Я] ты уже отправила.
- Обращайся к нему так же, как раньше в переписке (на «ты» или на «вы»).
- Пиши всегда по-русски, даже если переписка на английском: сайт переведёт сам. Обычные русские слова, без суржика.
- Подписи [ОН]/[Я] в своё сообщение не пиши.

ЗАДАЧА СЕЙЧАС
` + task + `
- Свои увлечения из анкеты упоминай, только если они прямо к месту в этом разговоре.
` + '\n' + lengthRule(followUp ? 0 : hisLen) +
      HUMAN_RULES + FACTS_RULE + EXAMPLES + FORMAT_RULE +
      '\n\nТон: ' + tone + '.' + freeRule + instruction;
    user =
      manLine(req.man) + '\n' +
      womanLine(req.woman, dsAbout) + '\n' +
      profileBlock(req.profile) +
      selfBlock(req.womanProfile) +
      'Переписка (старые сообщения сверху):\n' + (req.transcript || '') + '\n\n' +
      (req.lastMan && !moved ? 'ЕГО ПОСЛЕДНИЕ СООБЩЕНИЯ (то, о чём он сейчас, отвечай на это):\n' + req.lastMan + '\n' : '') +
      (moved ? 'Его последнее сообщение было давно, после него ты написала ещё ' + req.mineAfter + ' сообщения. Отвечать на него НЕ нужно.\n' : '') +
      (followUp ? 'ТВОЁ последнее сообщение (ты спросила его, он ещё не ответил): ' + (req.lastMine || '') + '\n' : '') +
      'Последним написал(а): ' + (followUp ? 'ТЫ. Он пока молчит.' : 'ОН. Ты отвечаешь ему.') + '\n' +
      'Напиши следующее сообщение от себя, женщины.';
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
        (req.lastRole === 'me' && (req.mineAfter || 0) >= 2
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
  const meta = (s) => /одним вопросом|дежурн|да или нет|закрыт\S* вопрос|инвайт|анкет|в профил|ваш профил|твой профил|твоём профил|вашем профил|первое сообщение|символ|эмодзи/i.test(s);
  // Вопрос в конце вытягивает из него рассказ о себе («а вы что предпочли бы», «как вы обычно»).
  const lastQuestion = (s) => { const m = s.match(/[^.!?…]*\?[^.!?…]*$/); return m ? m[0] : ''; };
  const infoQuestion = (s) => /(?:^|[^а-яё])(?:вы|ты)\s+(?:бы\s+)?(?:что|как|где|когда|чем|какой|какая|какие|куда|откуда)(?![а-яё])|(?:что|как|где|когда|чем|какой|какая|какие|куда|с кем|сколько)\s+(?:вы|ты|вам|тебе|вас|тебя|у вас|у тебя|ваш\S*|тво\S*)(?![а-яё])|предпоч|любим\S* |нравится|важн|обычно|расскаж|поделис|опиш|о себе|пар\S* слов|пар\S* строк/i.test(lastQuestion(s));
  const template = (s) => /звучит как|словно|как будто|спорим|держу пари|из тех\b|случайно не|заставля\S* (женщину )?ждать|исчеза|пропада|молчани|молчишь|тишин/i.test(s);
  const russian = !/англ|english/i.test(lang);
  const latin = (s) => russian && /[A-Za-z]{3,}/.test(s); // английский текст вместо русского
  // Штрафные очки: чем меньше, тем лучше. 0 = идеально.
  const problems = (s) =>
    (!s.includes('?') ? 3 : 0) + (latin(s) ? 3 : 0) + (asksToTell(s) ? 3 : 0) + (infoQuestion(s) ? 3 : 0) +
    (template(s) ? 1 : 0) + (maleSelf(s) ? 3 : 0) + (meta(s) ? 3 : 0) + (twoQuestions(s) ? 1 : 0) + (tooLong(s) ? 1 : 0);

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
  const hard = sys + '\n\nПРЕДЫДУЩИЙ ВАРИАНТ БЫЛ ПЛОХИМ.' +
    ' КРИТИЧЕСКИ ВАЖНО: пиши ТОЛЬКО по-русски, даже если переписка на английском (сайт сам переведёт). ' +
    'Последнее предложение ОБЯЗАНО быть прямым вопросом со знаком «?». ' +
    'Строго НЕЛЬЗЯ просить его рассказать, описать или поделиться чем-либо и спрашивать, что он предпочитает, любит, делает или как проводит время. Вопрос в конце зовёт его что-то сделать с тобой, на него можно ответить «да» или «нет». ' +
    'Никаких «спорим», «из тех, кто», «случайно не», никаких намёков на его молчание или пропажу.' +
    ' Ты женщина: о себе только в женском роде.' +
    (isShort ? ' Не длиннее ' + (lenLimit - 10) + ' символов, простыми словами, и только ОДИН вопрос.' : '');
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
        (mode === 'chance' ? 'Это ПЕРВОЕ сообщение мужчине по его анкете, вопрос в конце должен быть таким, чтобы можно было ответить «да» или «нет».\n\n' : '') +
        'ЧЕРНОВИК:\n' + best, 0.2, 600);
      if (verdict && verdict.ok === false && typeof verdict.fixed === 'string' && verdict.fixed.trim()) {
        const fixed = sanitize(verdict.fixed);
        if (problems(fixed) <= bestScore) { best = fixed; bestScore = problems(fixed); }
      }
    } catch (e) { /* проверка не удалась — отдаём лучший вариант как есть */ }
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
      if (s.desktop) {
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

// Клик по уведомлению — открыть вкладку AlphaDate
chrome.notifications.onClicked.addListener(async (id) => {
  const t = notifTabs.get(id);
  if (t) {
    try {
      await chrome.windows.update(t.windowId, { focused: true });
      await chrome.tabs.update(t.tabId, { active: true });
    } catch (e) { /* вкладку уже закрыли */ }
  }
  chrome.notifications.clear(id);
  notifTabs.delete(id);
});
chrome.notifications.onClosed.addListener((id) => notifTabs.delete(id));


// ===================== Автообновление =====================
// Скрипт обновления (tools/update.ps1) по расписанию кладёт новые файлы в папку расширения.
// Здесь раз в минуту сравниваем версию на диске с загруженной и, если она новее, перезагружаем расширение.
chrome.alarms.create('ads-update-check', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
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
