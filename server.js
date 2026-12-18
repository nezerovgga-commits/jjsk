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

/* ---------- /me ---------- */
app.post('/me', auth, async (req, res) => {
  const u = await ensureUser(req.tgUser);
  res.json({ bal: u.bal, username: u.username, firstName: u.first_name, photoUrl: u.photo_url });
});

/* ---------- /heartbeat /online ---------- */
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
app.post(`/webhook/${BOT_TOKEN}`, (req, res) => {
  bot.processUpdate(req.body);
  res.sendStatus(200);
});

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

  if (g.field[cell]) {
    g.active = false;
    res.json({ boom: true, field: g.field, bal: u.bal });
    return;
  }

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
