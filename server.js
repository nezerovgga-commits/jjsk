const express = require('express');
const crypto = require('crypto');
const TelegramBot = require('node-telegram-bot-api');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

const BOT_TOKEN = '8754357290:AAGbz6TFe_zP64Roo9rtudUXWjCnkVsJWhA';
const OWNER_CHAT_ID = '9071273799';
const PORT = process.env.PORT || 3000;
const WEBHOOK_URL = 'https://jerup-server.onrender.com';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const bot = new TelegramBot(BOT_TOKEN, { polling: false });

const onlineMap = {};
const games = {};
const processedCharges = new Set();

/* ---------- initData ---------- */
function verifyInitData(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return false;
  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hmac = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
  return hmac === hash;
}
function getUserFromInitData(initData) {
  const params = new URLSearchParams(initData);
  return JSON.parse(params.get('user'));
}
function auth(req, res, next) {
  const { initData } = req.body;
  if (!initData || !verifyInitData(initData)) return res.status(403).json({ error: 'Invalid initData' });
  req.tgUser = getUserFromInitData(initData);
  next();
}
async function ensureUser(u) {
  const { data, error } = await supabase.from('users').select('*').eq('id', u.id).single();
  if (error || !data) {
    const newUser = {
      id: u.id,
      bal: 0,
      username: u.username || '',
      first_name: u.first_name || 'Игрок',
      photo_url: u.photo_url || ''
    };
    await supabase.from('users').insert(newUser);
    return newUser;
  }
  await supabase.from('users').update({
    username: u.username || data.username,
    first_name: u.first_name || data.first_name,
    photo_url: u.photo_url || data.photo_url
  }).eq('id', u.id);
  return data;
}
function calcMult(n, m) { let x = 1; for (let k = 0; k < n; k++) x *= (25 - k) / (25 - m - k); return n ? Math.floor(x * 97) / 100 : 1; }

/* ---------- ДАННЫЕ ДЛЯ КЕЙСОВ/АПГРЕЙДА ---------- */
const GIFT_PRICES = {
  heart:15, bear:15, gift:25, rose:25, cake:50, bouquet:50, rocket:50, champagne:50,
  trophy:100, ring:100, diamond:100,
  lolpop:540, candycane:500, snowglobe:370, cookieheart:630, jellybunny:480, toybear:3370,
  evileye:900, sharptongue:4500, diamondring:3600, lovecandle:1100, crystalball:1300,
  signetring:3500, swisswatch:4700, vintagecigar:4500, scaredcat:24000, magicpotion:13480,
  heroichelmet:17600, astralshard:12500, nailbracelet:12000, durovscap:38000,
  perfumebottle:7200, plushpepe:350000, bowtie:150, hypnolollipop:200, easteregg:250,
  gingercookie:400, santahat:600, partysparkler:850, eternalrose:2500, genielamp:10000,
  lowrider:20000, jollychimp:35000, iongem:75000, preciouspeach:150000, heartlocket:350000,
  'standard-heart':15,'standard-bear':15,'standard-gift':25,'standard-rose':25,
  'standard-cake':50,'standard-bouquet':50,'standard-rocket':50,'standard-champagne':50,
  'standard-trophy':100,'standard-ring':100,'standard-diamond':100
};
const STAR_REWARDS = { star_1: 1, star_20: 20, star_50: 50 };
const CASE_DATA = {
  pocket: { cost:24, prizes:[
    {id:'heart',c:25},{id:'bear',c:25},{id:'gift',c:25},{id:'rose',c:24.9},{id:'snowglobe',c:0.1}
  ]},
  mix: { cost:48, prizes:[
    {id:'rose',c:20},{id:'cake',c:20},{id:'bouquet',c:20},{id:'rocket',c:20},{id:'champagne',c:19.9},{id:'jellybunny',c:0.1}
  ]},
  frost: { cost:62, prizes:[
    {id:'heart',c:10},{id:'bear',c:10},{id:'gift',c:10},{id:'rose',c:10},{id:'cake',c:10},
    {id:'snowglobe',c:20},{id:'jellybunny',c:15},{id:'candycane',c:15}
  ]},
  star: { cost:95, prizes:[
    {id:'star_1',c:31.9},{id:'star_20',c:32},{id:'star_50',c:36},{id:'snowglobe',c:0.1}
  ]},
  arctic: { cost:105, prizes:[
    {id:'snowglobe',c:28},{id:'jellybunny',c:23},{id:'candycane',c:18},{id:'lolpop',c:15},
    {id:'cookieheart',c:10},{id:'evileye',c:5},{id:'magicpotion',c:1}
  ]},
  snow: { cost:209, prizes:[
    {id:'snowglobe',c:20},{id:'jellybunny',c:18},{id:'candycane',c:16},{id:'lolpop',c:14},
    {id:'cookieheart',c:13},{id:'evileye',c:10},{id:'lovecandle',c:7},{id:'crystalball',c:2}
  ]},
  santa: { cost:219, prizes:[
    {id:'gift',c:18},{id:'bear',c:18},{id:'rose',c:14},{id:'cake',c:12},
    {id:'snowglobe',c:15},{id:'jellybunny',c:13},{id:'candycane',c:9},{id:'toybear',c:1}
  ]},
  candy: { cost:247, prizes:[
    {id:'candycane',c:24},{id:'lolpop',c:21},{id:'cookieheart',c:19},{id:'jellybunny',c:15},
    {id:'snowglobe',c:10},{id:'evileye',c:7},{id:'lovecandle',c:3},{id:'crystalball',c:1}
  ]},
  tree: { cost:314, prizes:[
    {id:'snowglobe',c:22.9},{id:'candycane',c:18},{id:'cookieheart',c:17},{id:'toybear',c:14},
    {id:'evileye',c:11},{id:'lovecandle',c:9},{id:'crystalball',c:5},{id:'signetring',c:3},{id:'plushpepe',c:0.1}
  ]},
  queen: { cost:418, prizes:[
    {id:'snowglobe',c:15},{id:'jellybunny',c:14},{id:'candycane',c:12},{id:'lolpop',c:11},
    {id:'cookieheart',c:10},{id:'evileye',c:9},{id:'lovecandle',c:8},{id:'crystalball',c:8},
    {id:'toybear',c:6},{id:'diamondring',c:5},{id:'sharptongue',c:2}
  ]},
  ice: { cost:618, prizes:[
    {id:'snowglobe',c:20},{id:'jellybunny',c:17},{id:'candycane',c:15},{id:'lolpop',c:14},
    {id:'cookieheart',c:12},{id:'evileye',c:9},{id:'lovecandle',c:6},{id:'crystalball',c:3},
    {id:'toybear',c:2.5},{id:'signetring',c:1},{id:'diamondring',c:0.4},{id:'sharptongue',c:0.1}
  ]},
  sugar: { cost:2375, prizes:[
    {id:'evileye',c:25},{id:'lovecandle',c:22},{id:'crystalball',c:18},{id:'toybear',c:13},
    {id:'signetring',c:9},{id:'diamondring',c:7},{id:'sharptongue',c:3},{id:'vintagecigar',c:2},{id:'plushpepe',c:1}
  ]},
  vintage: { cost:4750, prizes:[
    {id:'toybear',c:16},{id:'signetring',c:16},{id:'diamondring',c:16},{id:'sharptongue',c:12},
    {id:'vintagecigar',c:12},{id:'swisswatch',c:12},{id:'perfumebottle',c:10},
    {id:'nailbracelet',c:4},{id:'astralshard',c:1},{id:'durovscap',c:1}
  ]},
  clock: { cost:6650, prizes:[
    {id:'toybear',c:18},{id:'diamondring',c:16},{id:'signetring',c:16},{id:'swisswatch',c:16},
    {id:'vintagecigar',c:11},{id:'perfumebottle',c:10},{id:'nailbracelet',c:7},
    {id:'astralshard',c:3},{id:'durovscap',c:3}
  ]},
  crystal: { cost:11400, prizes:[
    {id:'nailbracelet',c:17},{id:'astralshard',c:17},{id:'magicpotion',c:16},{id:'heroichelmet',c:14},
    {id:'scaredcat',c:12},{id:'durovscap',c:10},{id:'perfumebottle',c:9},{id:'plushpepe',c:5}
  ]},
  moon: { cost:14250, prizes:[
    {id:'magicpotion',c:21},{id:'astralshard',c:19},{id:'nailbracelet',c:17},{id:'heroichelmet',c:15},
    {id:'scaredcat',c:10},{id:'durovscap',c:8},{id:'perfumebottle',c:5},{id:'swisswatch',c:3},{id:'plushpepe',c:2}
  ]},
  night: { cost:33250, prizes:[
    {id:'durovscap',c:22},{id:'scaredcat',c:18},{id:'heroichelmet',c:17},{id:'astralshard',c:13},
    {id:'nailbracelet',c:10},{id:'magicpotion',c:8},{id:'perfumebottle',c:6},{id:'plushpepe',c:6}
  ]},
  cosmic: { cost:42750, prizes:[
    {id:'durovscap',c:20},{id:'scaredcat',c:18},{id:'heroichelmet',c:16},{id:'astralshard',c:15},
    {id:'nailbracelet',c:11},{id:'magicpotion',c:9},{id:'plushpepe',c:5},{id:'swisswatch',c:6}
  ]},
  pepe: { cost:95000, prizes:[
    {id:'plushpepe',c:15},{id:'durovscap',c:18},{id:'scaredcat',c:18},{id:'heroichelmet',c:15},
    {id:'astralshard',c:13},{id:'magicpotion',c:9},{id:'nailbracelet',c:7},{id:'swisswatch',c:5}
  ]}
};

/* ---------- /me ---------- */
app.post('/me', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  res.json({ bal: u.bal, username: u.username, firstName: u.first_name, photoUrl: u.photo_url });
});

/* ---------- /heartbeat и /online ---------- */
app.post('/heartbeat', auth, (req, res) => { onlineMap[req.tgUser.id] = Date.now(); res.json({ ok: true }); });
app.get('/online', (req, res) => {
  const now = Date.now();
  for (const id in onlineMap) if (now - onlineMap[id] > 60000) delete onlineMap[id];
  res.json({ count: Object.keys(onlineMap).length });
});

/* ---------- /create-invoice ---------- */
app.post('/create-invoice', auth, async (req, res) => {
  const { amount } = req.body;
  if (!amount || amount < 10) return res.json({ error: 'Минимум 10★' });
  const u = await ensureUser(req.tgUser);
  const payload = `deposit:${u.id}:${amount}:${Date.now()}`;
  try {
    const link = await bot.createInvoiceLink('Пополнение JerUp', `Пополнение на ${amount}★ + бонус 5%`, payload, '', 'XTR', [{ label: `${amount}★`, amount }]);
    res.json({ invoiceLink: link });
  } catch (e) { console.error(e); res.json({ error: 'Ошибка создания счёта' }); }
});

/* ---------- Webhook ---------- */
app.post(`/webhook/${BOT_TOKEN}`, (req, res) => { bot.processUpdate(req.body); res.sendStatus(200); });

bot.on('pre_checkout_query', (query) => { bot.answerPreCheckoutQuery(query.id, true).catch(() => {}); });

bot.on('successful_payment', async (msg) => {
  const chargeId = msg.successful_payment.telegram_payment_charge_id;
  if (processedCharges.has(chargeId)) return;
  processedCharges.add(chargeId);
  const userId = msg.from.id;
  const amount = msg.successful_payment.total_amount;
  const bonus = Math.floor(amount * 0.05);
  const total = amount + bonus;
  const { data } = await supabase.from('users').select('bal').eq('id', userId).single();
  const cur = data ? data.bal : 0;
  if (!data) {
    await supabase.from('users').insert({ id: userId, bal: total });
  } else {
    await supabase.from('users').update({ bal: cur + total }).eq('id', userId);
  }
  bot.sendMessage(OWNER_CHAT_ID, `💰 Пополнение\nID: ${userId}\nСумма: ${amount}★ + бонус ${bonus}★`).catch(()=>{});
  bot.sendMessage(userId, `✅ Пополнено на ${amount}★ + бонус ${bonus}★`).catch(()=>{});
});

/* ---------- /withdraw ---------- */
app.post('/withdraw', auth, async (req, res) => {
  const { amount } = req.body;
  const u = await ensureUser(req.tgUser);
  if (!amount || amount < 15) return res.json({ error: 'Минимум 15★' });
  if (u.bal < amount) return res.json({ error: 'Недостаточно звёзд' });
  await supabase.from('users').update({ bal: u.bal - amount }).eq('id', u.id);
  await bot.sendMessage(OWNER_CHAT_ID, `💸 Заявка на вывод\nПользователь: @${u.username || u.id}\nСумма: ${amount}★\nОтправь подарок/деньги вручную.`).catch(()=>{});
  res.json({ ok: true, bal: u.bal - amount });
});

/* ---------- МИНЫ ---------- */
app.post('/mines/start', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { bet, mines } = req.body;
  const b = Math.floor(bet), m = Math.floor(mines);
  if (!b || b < 5 || b > 5000) return res.json({ error: 'Ставка от 5 до 5000' });
  if (!m || m < 1 || m > 10) return res.json({ error: 'Мин от 1 до 10' });
  if (u.bal < b) return res.json({ error: 'Недостаточно звёзд' });
  await supabase.from('users').update({ bal: u.bal - b }).eq('id', u.id);
  const field = Array(25).fill(false);
  let placed = 0;
  while (placed < m) { const i = crypto.randomInt(25); if (!field[i]) { field[i] = true; placed++; } }
  games[u.id] = { bet: b, mines: m, field, opened: [], mult: 1, active: true };
  res.json({ ok: true, bal: u.bal - b, mult: 1 });
});

app.post('/mines/open', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { cell } = req.body;
  const g = games[u.id];
  if (!g || !g.active) return res.json({ error: 'Игра не активна' });
  if (cell == null || cell < 0 || cell > 24) return res.json({ error: 'Некорректная клетка' });
  if (g.opened.includes(cell)) return res.json({ error: 'Уже открыта' });
  if (g.field[cell]) { g.active = false; res.json({ boom: true, field: g.field, bal: u.bal }); return; }
  g.opened.push(cell);
  g.mult = calcMult(g.opened.length, g.mines);
  if (g.opened.length === 25 - g.mines) {
    const win = Math.floor(g.bet * g.mult);
    await supabase.from('users').update({ bal: u.bal + win }).eq('id', u.id);
    g.active = false;
    res.json({ gem: true, mult: g.mult, bal: u.bal + win, autoWin: true, win });
    return;
  }
  res.json({ gem: true, mult: g.mult, bal: u.bal });
});

app.post('/mines/cashout', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const g = games[u.id];
  if (!g || !g.active) return res.json({ error: 'Игра не активна' });
  if (!g.opened.length) return res.json({ error: 'Откройте хотя бы одну клетку' });
  const win = Math.floor(g.bet * g.mult);
  await supabase.from('users').update({ bal: u.bal + win }).eq('id', u.id);
  g.active = false;
  res.json({ ok: true, win, mult: g.mult, bal: u.bal + win, field: g.field });
});

/* ---------- КЕЙСЫ ---------- */
app.post('/cases/open', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { caseId } = req.body;
  const c = CASE_DATA[caseId];
  if (!c) return res.json({ error: 'Кейс не найден' });
  if (u.bal < c.cost) return res.json({ error: 'Недостаточно звёзд' });

  let newBal = u.bal - c.cost;

  const r = Math.random() * 100;
  let acc = 0, prize = c.prizes[c.prizes.length - 1];
  for (const p of c.prizes) { acc += p.c; if (r <= acc) { prize = p; break; } }

  if (STAR_REWARDS[prize.id]) {
    newBal += STAR_REWARDS[prize.id];
  } else {
    await supabase.from('inventory').insert({
      user_id: u.id,
      gift_slug: prize.id,
      gift_name: prize.id,
      price: GIFT_PRICES[prize.id] || 0
    });
  }

  await supabase.from('users').update({ bal: newBal }).eq('id', u.id);
  res.json({ ok: true, bal: newBal, prize: prize.id });
});

/* ---------- АПГРЕЙД ---------- */
app.post('/upgrade/start', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { bet, targetPrice } = req.body;
  if (!bet || bet < 1) return res.json({ error: 'Минимум 1★' });
  if (u.bal < bet) return res.json({ error: 'Недостаточно звёзд' });

  const chance = Math.min(100, (bet / targetPrice) * 100);
  const mult = targetPrice / bet;

  await supabase.from('users').update({ bal: u.bal - bet }).eq('id', u.id);
  res.json({ ok: true, bal: u.bal - bet, chance, mult });
});

app.post('/upgrade/finish', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { win, prizeSlug } = req.body;
  if (!win) return res.json({ ok: true, bal: u.bal, win: 0 });

  let newBal = u.bal;
  if (prizeSlug) {
    await supabase.from('inventory').insert({
      user_id: u.id,
      gift_slug: prizeSlug,
      gift_name: prizeSlug,
      price: GIFT_PRICES[prizeSlug] || 0
    });
  }
  await supabase.from('users').update({ bal: newBal }).eq('id', u.id);
  res.json({ ok: true, bal: newBal, win: prizeSlug });
});

/* ---------- ИНВЕНТАРЬ ---------- */
app.post('/inventory', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { data } = await supabase.from('inventory').select('*').eq('user_id', u.id);
  res.json({ items: data || [] });
});

app.post('/inventory/sell', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  const { itemId } = req.body;
  const { data } = await supabase.from('inventory').select('*').eq('user_id', u.id).eq('id', itemId).single();
  if (!data) return res.json({ error: 'Не найдено' });

  await supabase.from('inventory').delete().eq('id', itemId);
  const newBal = u.bal + (data.price || 0);
  await supabase.from('users').update({ bal: newBal }).eq('id', u.id);
  res.json({ ok: true, bal: newBal });
});

/* ---------- /start ---------- */
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  const photoUrl = 'https://raw.githubusercontent.com/nezerovgga-commits/jerup/main/file_00000000aabc81f488bdd81c888eb18a.png';
  bot.sendPhoto(chatId, photoUrl, {
    caption: 'Добро пожаловать в JerUp! Нажми «Играй!» внизу, чтобы открыть приложение.'
  }).catch(()=>{});
});

/* ---------- Запуск + webhook ---------- */
app.listen(PORT, '0.0.0.0', async () => {
  console.log(`Server running on port ${PORT}`);
  try {
    await bot.setWebHook(`${WEBHOOK_URL}/webhook/${BOT_TOKEN}`);
    console.log('Webhook set successfully');
  } catch (e) {
    console.error('Webhook error:', e.message);
  }
});
