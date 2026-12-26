const express = require('express');
const crypto = require('crypto');
const TelegramBot = require('node-telegram-bot-api');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Токен только из переменных окружения, в коде его быть не должно
const { BOT_TOKEN, SUPABASE_URL, SUPABASE_KEY } = process.env;
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID || '9071273799';
const PORT = process.env.PORT || 3000;
const WEBHOOK_URL = process.env.WEBHOOK_URL || 'https://jerup-server.onrender.com';
if (!BOT_TOKEN) throw new Error('Не задана переменная окружения BOT_TOKEN');
if (!SUPABASE_URL) throw new Error('Не задана переменная окружения SUPABASE_URL');
if (!SUPABASE_KEY) throw new Error('Не задана переменная окружения SUPABASE_KEY');

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const bot = new TelegramBot(BOT_TOKEN, { polling: false });
const WEBHOOK_SECRET = crypto.createHash('sha256').update('wh:' + BOT_TOKEN).digest('hex');

const CASE_RTP = 0.9;
const UPGRADE_EDGE = 0.85;
const BONUS_ZONE = 2;
const STREAK = [2, 4, 8, 16, 32, 64, 100];
const MAX_WIN = 500000;

const onlineMap = new Map();
const games = Object.create(null);
const processedCharges = new Set();
const wins = [];

/* ---------- Очередь на пользователя: параллельные запросы выполняются по одному ---------- */

const queues = new Map();
function withLock(id, fn) {
  const key = String(id);
  const run = (queues.get(key) || Promise.resolve()).then(fn);
  const tail = run.catch(() => {}).then(() => { if (queues.get(key) === tail) queues.delete(key); });
  queues.set(key, tail);
  return run;
}

/* ---------- Авторизация ---------- */

function verifyInitData(initData) {
  if (typeof initData !== 'string' || !initData) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash') || '';
    params.delete('hash');
    const str = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const expected = crypto.createHmac('sha256', secret).update(str).digest();
    const received = Buffer.from(hash, 'hex');
    if (received.length !== expected.length || !crypto.timingSafeEqual(expected, received)) return null;
    if (Date.now() / 1000 - Number(params.get('auth_date')) > 86400) return null;
    const user = JSON.parse(params.get('user'));
    return user && user.id ? user : null;
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const user = verifyInitData(req.body && req.body.initData);
  if (!user) return res.status(403).json({ error: 'Откройте приложение заново' });
  req.tgUser = user;
  next();
}

// Маршрут с деньгами: авторизация + очередь + перехват ошибок
function money(path, handler) {
  app.post(path, auth, (req, res) => withLock(req.tgUser.id, async () => {
    try {
      const user = await ensureUser(req.tgUser);
      res.json(await handler(req, user));
    } catch (error) {
      console.error(path, error);
      res.status(500).json({ error: 'Ошибка сервера' });
    }
  }));
}

/* ---------- База ---------- */

const must = result => { if (result.error) throw result.error; return result.data; };

async function ensureUser(tu) {
  const found = must(await supabase.from('users').select('*').eq('id', tu.id).maybeSingle());
  const profile = {
    username: tu.username || (found && found.username) || '',
    first_name: tu.first_name || (found && found.first_name) || 'Игрок',
    photo_url: tu.photo_url || (found && found.photo_url) || ''
  };
  if (!found) return must(await supabase.from('users').insert({ id: tu.id, bal: 0, ...profile }).select('*').single());
  must(await supabase.from('users').update(profile).eq('id', tu.id));
  return { ...found, ...profile };
}

const setBal = async (id, bal) => must(await supabase.from('users').update({ bal }).eq('id', id));
const addItem = async (userId, slug, price) =>
  must(await supabase.from('inventory').insert({ user_id: userId, gift_slug: slug, gift_name: slug, price }));
const findItem = async (userId, id) =>
  must(await supabase.from('inventory').select('*').eq('user_id', userId).eq('id', id).maybeSingle());
const removeItem = async (userId, id) =>
  must(await supabase.from('inventory').delete().eq('user_id', userId).eq('id', id).select('id').maybeSingle());

// Отыгрыш пополнений. Нужна колонка users.wager; без неё игра работает, но ограничения нет.
async function changeWager(user, delta) {
  if (user.wager === undefined) return;
  const next = Math.max(0, Number(user.wager) + delta);
  const { error } = await supabase.from('users').update({ wager: next }).eq('id', user.id);
  if (error) console.error('wager:', error.message);
  else user.wager = next;
}

function addWin(user, game, prize, amount, slug = null) {
  wins.unshift({ name: String(user.first_name || 'Игрок').slice(0, 20), game, prize, amount, slug, photo: user.photo_url || '', at: Date.now() });
  wins.length = Math.min(wins.length, 30);
}

/* ---------- Каталог ---------- */

const GIFT_PRICES = {
  heart: 15, bear: 15, gift: 25, rose: 25, cake: 50, bouquet: 50, rocket: 50, champagne: 50,
  trophy: 100, ring: 100, diamond: 100,
  lolpop: 540, candycane: 500, snowglobe: 370, cookieheart: 630, jellybunny: 480, toybear: 3370,
  evileye: 900, sharptongue: 4500, diamondring: 3600, lovecandle: 1100, crystalball: 1300,
  signetring: 3500, swisswatch: 4700, vintagecigar: 4500, scaredcat: 24000, magicpotion: 13480,
  heroichelmet: 17600, astralshard: 12500, nailbracelet: 12000, durovscap: 38000,
  perfumebottle: 7200, plushpepe: 350000,
  bowtie: 150, hypnolollipop: 200, easteregg: 250, gingercookie: 400, santahat: 600,
  partysparkler: 850, eternalrose: 2500, genielamp: 10000, lowrider: 20000, jollychimp: 35000,
  iongem: 75000, preciouspeach: 150000, heartlocket: 350000
};
const STAR_REWARDS = { star_1: 1, star_20: 20, star_50: 50 };

const RAW_CASES = {
  pocket: [24, { heart: 25, bear: 25, gift: 25, rose: 24.9, snowglobe: 0.1 }],
  mix: [48, { rose: 20, cake: 20, bouquet: 20, rocket: 20, champagne: 19.9, jellybunny: 0.1 }],
  frost: [62, { heart: 10, bear: 10, gift: 10, rose: 10, cake: 10, snowglobe: 20, jellybunny: 15, candycane: 15 }],
  star: [95, { star_1: 31.9, star_20: 32, star_50: 36, snowglobe: 0.1 }],
  arctic: [105, { snowglobe: 28, jellybunny: 23, candycane: 18, lolpop: 15, cookieheart: 10, evileye: 5, magicpotion: 1 }],
  snow: [209, { snowglobe: 20, jellybunny: 18, candycane: 16, lolpop: 14, cookieheart: 13, evileye: 10, lovecandle: 7, crystalball: 2 }],
  santa: [219, { gift: 18, bear: 18, rose: 14, cake: 12, snowglobe: 15, jellybunny: 13, candycane: 9, toybear: 1 }],
  candy: [247, { candycane: 24, lolpop: 21, cookieheart: 19, jellybunny: 15, snowglobe: 10, evileye: 7, lovecandle: 3, crystalball: 1 }],
  tree: [314, { snowglobe: 22.9, candycane: 18, cookieheart: 17, toybear: 14, evileye: 11, lovecandle: 9, crystalball: 5, signetring: 3 }],
  queen: [418, { snowglobe: 15, jellybunny: 14, candycane: 12, lolpop: 11, cookieheart: 10, evileye: 9, lovecandle: 8, crystalball: 8, toybear: 6, diamondring: 5, sharptongue: 2 }],
  ice: [618, { snowglobe: 20, jellybunny: 17, candycane: 15, lolpop: 14, cookieheart: 12, evileye: 9, lovecandle: 6, crystalball: 3, toybear: 2.5, signetring: 1, diamondring: 0.4, sharptongue: 0.1 }],
  sugar: [2170, { evileye: 25, lovecandle: 22, crystalball: 18, toybear: 13, signetring: 9, diamondring: 7, sharptongue: 3, vintagecigar: 2 }],
  vintage: [4750, { toybear: 16, signetring: 16, diamondring: 16, sharptongue: 12, vintagecigar: 12, swisswatch: 12, perfumebottle: 10, nailbracelet: 4, astralshard: 1, durovscap: 1 }],
  clock: [6650, { toybear: 18, diamondring: 16, signetring: 16, swisswatch: 16, vintagecigar: 11, perfumebottle: 10, nailbracelet: 7, astralshard: 3, durovscap: 3 }],
  crystal: [11400, { nailbracelet: 17, astralshard: 17, magicpotion: 16, heroichelmet: 14, scaredcat: 12, durovscap: 10, perfumebottle: 9, plushpepe: 5 }],
  moon: [14250, { magicpotion: 21, astralshard: 19, nailbracelet: 17, heroichelmet: 15, scaredcat: 10, durovscap: 8, perfumebottle: 5, swisswatch: 3, plushpepe: 2 }],
  night: [33250, { durovscap: 22, scaredcat: 18, heroichelmet: 17, astralshard: 13, nailbracelet: 10, magicpotion: 8, perfumebottle: 6, plushpepe: 6 }],
  cosmic: [42750, { durovscap: 20, scaredcat: 18, heroichelmet: 16, astralshard: 15, nailbracelet: 11, magicpotion: 9, plushpepe: 5, swisswatch: 6 }],
  pepe: [95000, { plushpepe: 15, durovscap: 18, scaredcat: 18, heroichelmet: 15, astralshard: 13, magicpotion: 9, nailbracelet: 7, swisswatch: 5 }]
};

// Кейс не должен в среднем приносить игроку прибыль
const CASE_DATA = {};
for (const [id, [baseCost, weights]] of Object.entries(RAW_CASES)) {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let prizes = Object.entries(weights).map(([pid, w]) => ({ id: pid, p: w / total, v: STAR_REWARDS[pid] || GIFT_PRICES[pid] }));
  const ev = prizes.reduce((s, x) => s + x.p * x.v, 0);
  const cheap = prizes.reduce((a, b) => (b.v < a.v ? b : a));
  let cost = baseCost;
  if (cheap.v > cost * CASE_RTP) cost = Math.ceil(ev / CASE_RTP);
  else if (ev > cost * CASE_RTP) {
    const k = (ev - cost * CASE_RTP) / (ev - cheap.v);
    prizes = prizes.map(x => ({ ...x, p: x.p * (1 - k) + (x.id === cheap.id ? k : 0) }));
  }
  CASE_DATA[id] = { cost, prizes };
}

const random01 = () => crypto.randomInt(1000000000) / 1000000000;

/* ---------- Апгрейдер ---------- */

function simulateStreak(bet) {
  const gifts = Object.entries(GIFT_PRICES).filter(([, p]) => p > bet && p <= bet * 100).sort((a, b) => a[1] - b[1]);
  const steps = [];
  let previous = bet;
  for (const m of STREAK) {
    const list = gifts.filter(([, p]) => p > previous);
    if (!list.length) break;
    const [slug, price] = list.reduce((best, g) => (Math.abs(g[1] - bet * m) < Math.abs(best[1] - bet * m) ? g : best));
    const chance = bet / price * 50;
    const won = random01() * 100 < chance;
    steps.push({ slug, price, multiplier: Number((price / bet).toFixed(2)), chance: Number(chance.toFixed(4)), won });
    if (won) return { won, prizeSlug: slug, prizePrice: price, steps };
    previous = price;
  }
  return { won: false, prizeSlug: null, prizePrice: 0, steps };
}

money('/upgrade/start', async (req, user) => {
  const balance = Number(user.bal) || 0;
  const stakeId = req.body.stakeItemId || null;
  const targetSlug = String(req.body.targetSlug || '').toLowerCase().replace(/^standard-/, '');
  if (!Object.prototype.hasOwnProperty.call(GIFT_PRICES, targetSlug)) return { error: 'Неизвестный подарок' };
  const targetPrice = GIFT_PRICES[targetSlug];

  let bet = Math.floor(Number(req.body.bet));
  let stake = null;
  if (stakeId) {
    stake = await findItem(user.id, stakeId);
    if (!stake) return { error: 'Подарок не найден в инвентаре' };
    bet = Math.floor(Number(stake.price));
  }
  if (!Number.isSafeInteger(bet) || bet < 1) return { error: 'Минимум 1★' };
  if (targetPrice <= bet) return { error: 'Подарок должен быть дороже ставки' };
  if (targetPrice > bet * 100) return { error: 'Максимальный множитель — ×100' };
  if (!stake && balance < bet) return { error: 'Недостаточно звёзд' };

  let newBalance = balance;
  if (stake) {
    if (!(await removeItem(user.id, stakeId))) return { error: 'Подарок уже использован' };
  } else {
    newBalance = balance - bet;
    await setBal(user.id, newBalance);
  }

  const chance = bet / targetPrice * UPGRADE_EDGE * 100;
  const wheelRoll = random01() * 100;
  let win = wheelRoll < chance;
  let prizeSlug = win ? targetSlug : null;
  let prizePrice = win ? targetPrice : 0;
  const bonusTriggered = !win && wheelRoll < chance + BONUS_ZONE;
  let bonusSteps = [];
  if (bonusTriggered) {
    const streak = simulateStreak(bet);
    ({ won: win, prizeSlug, prizePrice, steps: bonusSteps } = streak);
  }

  if (win) {
    try {
      await addItem(user.id, prizeSlug, prizePrice);
    } catch (error) {
      // возвращаем ставку, если приз не сохранился
      if (stake) await addItem(user.id, stake.gift_slug, stake.price);
      else await setBal(user.id, balance);
      throw error;
    }
    addWin(user, 'Апгрейд', prizeSlug, prizePrice, prizeSlug);
  }
  await changeWager(user, -bet);

  return {
    ok: true, bal: newBalance, win, prize: prizeSlug, prizeSlug, prizePrice, chance,
    bonusTriggered, bonusSteps, wheelRoll, bonusZone: { width: BONUS_ZONE }
  };
});

/* ---------- Профиль, онлайн, Live ---------- */

money('/me', async (req, user) => ({
  bal: Number(user.bal) || 0,
  username: user.username || '',
  firstName: user.first_name || 'Игрок',
  photoUrl: /^https:\/\/[^"'<>\s]+$/.test(user.photo_url || '') ? user.photo_url : ''
}));

const ROOMS = ['menu', 'mines', 'upgrade', 'cases'];
app.post('/heartbeat', auth, (req, res) => {
  const id = String(req.tgUser.id);
  if (req.body.leave) onlineMap.delete(id);
  else onlineMap.set(id, { room: ROOMS.includes(req.body.room) ? req.body.room : 'menu', at: Date.now() });
  res.json({ ok: true });
});

app.get('/online', (req, res) => {
  const rooms = { menu: 0, mines: 0, upgrade: 0, cases: 0 };
  for (const [id, d] of onlineMap) {
    if (Date.now() - d.at > 25000) onlineMap.delete(id);
    else rooms[d.room]++;
  }
  res.json({ count: onlineMap.size, rooms });
});

// Задержка, чтобы лента не раскрывала результат до конца анимации
app.get('/live', (req, res) => {
  res.json({ items: wins.filter(w => Date.now() - w.at > 8000).slice(0, 15) });
});

/* ---------- Пополнение ---------- */

app.post('/create-invoice', auth, async (req, res) => {
  const amount = Number(req.body.amount);
  if (!Number.isSafeInteger(amount) || amount < 10 || amount > 100000) return res.json({ error: 'Сумма от 10 до 100000★' });
  try {
    const invoiceLink = await bot.createInvoiceLink(
      'Пополнение JerUp', `Пополнение на ${amount}★ + бонус 5%`,
      `deposit:${req.tgUser.id}:${amount}:${Date.now()}`, '', 'XTR', [{ label: `${amount}★`, amount }]);
    res.json({ invoiceLink });
  } catch (error) {
    console.error('Create invoice error:', error);
    res.json({ error: 'Ошибка создания счёта' });
  }
});

// Принимаем обновления только от Telegram: проверяется секретный заголовок
app.post('/webhook', (req, res) => {
  if (req.get('X-Telegram-Bot-Api-Secret-Token') !== WEBHOOK_SECRET) return res.sendStatus(403);
  bot.processUpdate(req.body);
  res.sendStatus(200);
});

bot.on('pre_checkout_query', q => {
  const [type, uid, amount] = String(q.invoice_payload).split(':');
  const ok = type === 'deposit' && Number(uid) === q.from.id && Number(amount) === q.total_amount && q.currency === 'XTR';
  bot.answerPreCheckoutQuery(q.id, ok, ok ? {} : { error_message: 'Неверный счёт' }).catch(() => {});
});

bot.on('successful_payment', msg => withLock(msg.from.id, async () => {
  const pay = msg.successful_payment;
  const chargeId = pay.telegram_payment_charge_id;
  if (!chargeId || pay.currency !== 'XTR' || processedCharges.has(chargeId)) return;
  const amount = Number(pay.total_amount);
  try {
    const user = await ensureUser(msg.from);
    const percent = Number(user.deposit_bonus) || 0;
    const bonus = Math.floor(amount * 0.05) + Math.floor(amount * percent / 100);
    await setBal(user.id, (Number(user.bal) || 0) + amount + bonus);
    processedCharges.add(chargeId);
    if (percent) must(await supabase.from('users').update({ deposit_bonus: 0 }).eq('id', user.id));
    await changeWager(user, (amount + bonus) * 2);
    bot.sendMessage(OWNER_CHAT_ID, `💰 Пополнение\nID: ${user.id}\nСумма: ${amount}★ + бонус ${bonus}★`).catch(() => {});
    bot.sendMessage(user.id, `✅ Пополнено на ${amount}★ + бонус ${bonus}★`).catch(() => {});
  } catch (error) {
    console.error('Successful payment error:', chargeId, error);
    bot.sendMessage(OWNER_CHAT_ID, `⚠️ Не зачислено: ID ${msg.from.id}, ${amount}★, платёж ${chargeId}`).catch(() => {});
  }
}));

/* ---------- Вывод ---------- */

money('/withdraw', async (req, user) => {
  const amount = Number(req.body.amount);
  const balance = Number(user.bal) || 0;
  if (!Number.isSafeInteger(amount) || amount < 15) return { error: 'Минимум 15★' };
  if (Number(user.wager) > 0) return { error: `До вывода проставьте ещё ${user.wager}★` };
  if (balance < amount) return { error: 'Недостаточно звёзд' };
  await setBal(user.id, balance - amount);
  await bot.sendMessage(OWNER_CHAT_ID,
    `💸 Заявка на вывод\nПользователь: @${user.username || user.id} (ID ${user.id})\nСумма: ${amount}★\nОтправь подарок/деньги вручную.`
  ).catch(e => console.error('Withdraw notify:', user.id, amount, e.message));
  return { ok: true, bal: balance - amount };
});

/* ---------- Мины ---------- */

function calcMult(n, m) {
  let value = 1;
  for (let k = 0; k < n; k++) value *= (25 - k) / (25 - m - k);
  return n ? Math.floor(value * 97) / 100 : 1;
}

async function payMines(user, game) {
  const win = Math.min(MAX_WIN, Math.floor(game.bet * game.mult));
  const bal = (Number(user.bal) || 0) + win;
  await setBal(user.id, bal);
  game.active = false;
  user.bal = bal;
  await changeWager(user, -game.bet);
  if (win > game.bet) addWin(user, 'Мины', `×${game.mult.toFixed(2)}`, win);
  return { win, mult: game.mult, bal };
}

money('/mines/start', async (req, user) => {
  const bet = Number(req.body.bet), mines = Number(req.body.mines);
  if (!Number.isInteger(bet) || bet < 5 || bet > 5000) return { error: 'Ставка от 5 до 5000' };
  if (!Number.isInteger(mines) || mines < 1 || mines > 10) return { error: 'Мин от 1 до 10' };
  const old = games[user.id];
  if (old && old.active) { // незаконченная игра
    if (old.opened.length) await payMines(user, old);
    else { user.bal = Number(user.bal) + old.bet; await setBal(user.id, user.bal); old.active = false; }
  }
  const balance = Number(user.bal) || 0;
  if (balance < bet) return { error: 'Недостаточно звёзд' };
  await setBal(user.id, balance - bet);
  const field = Array(25).fill(false);
  for (let placed = 0; placed < mines;) {
    const i = crypto.randomInt(25);
    if (!field[i]) { field[i] = true; placed++; }
  }
  games[user.id] = { bet, mines, field, opened: [], mult: 1, active: true };
  return { ok: true, bal: balance - bet, mult: 1 };
});

money('/mines/open', async (req, user) => {
  const cell = req.body.cell;
  const game = games[user.id];
  if (!game || !game.active) return { error: 'Игра не активна' };
  if (!Number.isInteger(cell) || cell < 0 || cell > 24) return { error: 'Некорректная клетка' };
  if (game.opened.includes(cell)) return { error: 'Уже открыта' };
  if (game.field[cell]) {
    game.active = false;
    await changeWager(user, -game.bet);
    return { boom: true, field: game.field, bal: Number(user.bal) || 0 };
  }
  game.opened.push(cell);
  game.mult = calcMult(game.opened.length, game.mines);
  if (game.opened.length === 25 - game.mines) return { gem: true, autoWin: true, ...(await payMines(user, game)) };
  return { gem: true, mult: game.mult, bal: Number(user.bal) || 0 };
});

money('/mines/cashout', async (req, user) => {
  const game = games[user.id];
  if (!game || !game.active) return { error: 'Игра не активна' };
  if (!game.opened.length) return { error: 'Откройте хотя бы одну клетку' };
  return { ok: true, field: game.field, ...(await payMines(user, game)) };
});

/* ---------- Кейсы и инвентарь ---------- */

money('/cases/open', async (req, user) => {
  const box = Object.prototype.hasOwnProperty.call(CASE_DATA, req.body.caseId) && CASE_DATA[req.body.caseId];
  if (!box) return { error: 'Кейс не найден' };
  const balance = Number(user.bal) || 0;
  if (balance < box.cost) return { error: 'Недостаточно звёзд' };

  let roll = random01();
  let prize = box.prizes[0];
  for (const item of box.prizes) {
    roll -= item.p;
    if (roll < 0) { prize = item; break; }
  }

  const stars = STAR_REWARDS[prize.id] || 0;
  const bal = balance - box.cost + stars;
  await setBal(user.id, bal); // сначала списываем, потом выдаём
  if (!stars) {
    try { await addItem(user.id, prize.id, prize.v); }
    catch (error) { await setBal(user.id, balance); throw error; }
  }
  await changeWager(user, -box.cost);
  if (prize.v > box.cost) addWin(user, 'Кейс', stars ? 'Звёзды' : prize.id, prize.v, prize.id);
  return { ok: true, bal, prize: prize.id };
});

money('/inventory', async (req, user) => ({
  items: must(await supabase.from('inventory').select('*').eq('user_id', user.id).order('id', { ascending: false })) || []
}));

money('/inventory/sell', async (req, user) => {
  const id = req.body.itemId;
  if (id == null) return { error: 'Не указан подарок' };
  const item = await findItem(user.id, id);
  if (!item || !(await removeItem(user.id, id))) return { error: 'Не найдено' };
  const bal = (Number(user.bal) || 0) + (Number(item.price) || 0);
  try { await setBal(user.id, bal); }
  catch (error) { await addItem(user.id, item.gift_slug, item.price); throw error; }
  return { ok: true, bal };
});

/* ---------- Промокоды ---------- */

const promoTries = new Map();
setInterval(() => promoTries.clear(), 60000).unref();

money('/promo', async (req, user) => {
  const tries = (promoTries.get(user.id) || 0) + 1;
  promoTries.set(user.id, tries);
  if (tries > 5) return { error: 'Слишком много попыток, подождите минуту' };
  const code = String(req.body.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_]{3,24}$/.test(code)) return { error: 'Неверный промокод' };
  if (user.wager === undefined || user.deposit_bonus === undefined) return { error: 'Промокоды пока не настроены' };

  // очередь по коду, чтобы лимит активаций нельзя было превысить
  return withLock('promo:' + code, async () => {
    const promo = must(await supabase.from('promo_codes').select('*').eq('code', code).maybeSingle());
    if (!promo || (promo.expires_at && Date.parse(promo.expires_at) < Date.now())) return { error: 'Промокод не найден или истёк' };
    if (must(await supabase.from('promo_uses').select('code').eq('code', code).eq('user_id', user.id).maybeSingle())) {
      return { error: 'Вы уже активировали этот код' };
    }
    if (promo.uses >= promo.max_uses) return { error: 'Активации закончились' };
    if (promo.type === 'deposit' && Number(user.deposit_bonus) > 0) return { error: 'Сначала используйте прошлый бонус к пополнению' };

    must(await supabase.from('promo_uses').insert({ code, user_id: user.id }));
    must(await supabase.from('promo_codes').update({ uses: promo.uses + 1 }).eq('code', code));

    if (promo.type === 'deposit') {
      must(await supabase.from('users').update({ deposit_bonus: promo.value }).eq('id', user.id));
      return { ok: true, bal: Number(user.bal) || 0, message: `+${promo.value}% к следующему пополнению` };
    }
    await changeWager(user, promo.value * 2);
    const bal = (Number(user.bal) || 0) + promo.value;
    await setBal(user.id, bal);
    return { ok: true, bal, message: `Начислено ${promo.value}★` };
  });
});

// Команды доступны только владельцу в личном чате с ботом
const isOwner = msg => String(msg.from.id) === String(OWNER_CHAT_ID) && msg.chat.type === 'private';
const reply = (msg, text) => bot.sendMessage(msg.chat.id, text).catch(() => {});
function ownerCommand(regex, handler) {
  bot.onText(regex, async (msg, match) => {
    if (!isOwner(msg)) return;
    try { await handler(msg, match); }
    catch (error) { console.error('promo command:', error); reply(msg, 'Ошибка: ' + error.message); }
  });
}

ownerCommand(/^\/promo(?:\s+(.*))?$/, async (msg, match) => {
  const [type, v, u, d, custom] = String(match[1] || '').trim().split(/\s+/);
  const value = Number(v), maxUses = Number(u), days = Number(d || 0);
  const code = (custom || crypto.randomBytes(4).toString('hex')).toUpperCase();
  const valid = (type === 'stars' || type === 'deposit') && Number.isInteger(value) && value >= 1 &&
    value <= (type === 'stars' ? 100000 : 100) && Number.isInteger(maxUses) && maxUses >= 1 &&
    Number.isInteger(days) && days >= 0 && days <= 365 && /^[A-Z0-9_]{3,24}$/.test(code);
  if (!valid) return reply(msg, 'Как создать:\n/promo stars 50 100 — 50★, 100 активаций\n/promo deposit 20 50 — +20% к пополнению\n/promo stars 50 100 7 NEWYEAR — на 7 дней, свой код (0 дней = бессрочно)\n\n/promos — список\n/delpromo КОД — удалить');
  must(await supabase.from('promo_codes').insert({
    code, type, value, max_uses: maxUses, uses: 0,
    expires_at: days ? new Date(Date.now() + days * 86400000).toISOString() : null
  }));
  reply(msg, `✅ Промокод ${code}\n${type === 'stars' ? value + '★' : '+' + value + '% к пополнению'}\nАктиваций: ${maxUses}\nСрок: ${days ? days + ' дн.' : 'бессрочно'}`);
});

ownerCommand(/^\/promos$/, async msg => {
  const list = must(await supabase.from('promo_codes').select('*').order('code')) || [];
  reply(msg, list.slice(0, 50).map(x => `${x.code}: ${x.type === 'stars' ? x.value + '★' : '+' + x.value + '%'} (${x.uses}/${x.max_uses})`).join('\n') || 'Промокодов нет');
});

ownerCommand(/^\/delpromo\s+(\S+)$/, async (msg, match) => {
  const code = match[1].toUpperCase();
  must(await supabase.from('promo_codes').delete().eq('code', code));
  reply(msg, `Код ${code} удалён`);
});

/* ---------- /start и запуск ---------- */

bot.onText(/\/start/, msg => {
  bot.sendPhoto(msg.chat.id,
    'https://raw.githubusercontent.com/nezerovgga-commits/jerup/main/file_00000000aabc81f488bdd81c888eb18a.png',
    { caption: 'Добро пожаловать в JerUp! Нажми «Играй!» внизу, чтобы открыть приложение.' }
  ).catch(() => {});
});

if (require.main === module) app.listen(PORT, '0.0.0.0', async () => {
  console.log(`Server running on port ${PORT}`);
  try {
    await bot.setWebHook(`${WEBHOOK_URL}/webhook`, { secret_token: WEBHOOK_SECRET });
    console.log('Webhook set successfully');
  } catch (error) {
    console.error('Webhook error:', error.message);
  }
});

module.exports = { app, CASE_DATA };
