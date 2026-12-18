const express = require('express');
const crypto = require('crypto');
const TelegramBot = require('node-telegram-bot-api');

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// ⚠️ Новый токен (после теста лучше перенести в Environment Variable)
const BOT_TOKEN = '8754357290:AAGbz6TFe_zP64Roo9rtudUXWjCnkVsJWhA';
const OWNER_CHAT_ID = '9071273799';
const PORT = process.env.PORT || 3000;
const WEBHOOK_URL = 'https://jerup-server.onrender.com';

// polling: false — используем webhook
const bot = new TelegramBot(BOT_TOKEN, { polling: false });

/* ---------- Хранилище ---------- */
const users = {};
const onlineMap = {};
const games = {};
const processedCharges = new Set();

/* ---------- Проверка initData ---------- */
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
function ensureUser(u) {
  if (!users[u.id]) users[u.id] = { bal: 0, username: u.username || '', firstName: u.first_name || 'Игрок', photoUrl: u.photo_url || '' };
  users[u.id].username = u.username || users[u.id].username;
  users[u.id].firstName = u.first_name || users[u.id].firstName;
  users[u.id].photoUrl = u.photo_url || users[u.id].photoUrl;
  return users[u.id];
}
function calcMult(n, m) { let x = 1; for (let k = 0; k < n; k++) x *= (25 - k) / (25 - m - k); return n ? Math.floor(x * 97) / 100 : 1; }

/* ---------- /me ---------- */
app.post('/me', auth, (req, res) => {
  const u = ensureUser(req.tgUser);
  res.json({ bal: u.bal, username: u.username, firstName: u.firstName, photoUrl: u.photoUrl });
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
  const u = ensureUser(req.tgUser);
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

/* ---------- pre_checkout_query ---------- */
bot.on('pre_checkout_query', (query) => { bot.answerPreCheckoutQuery(query.id, true).catch(() => {}); });

/* ---------- successful_payment ---------- */
bot.on('successful_payment', (msg) => {
  const chargeId = msg.successful_payment.telegram_payment_charge_id;
  if (processedCharges.has(chargeId)) return;
  processedCharges.add(chargeId);
  const userId = msg.from.id;
  const amount = msg.successful_payment.total_amount;
  const bonus = Math.floor(amount * 0.05);
  const total = amount + bonus;
  if (!users[userId]) users[userId] = { bal: 0 };
  users[userId].bal += total;
  bot.sendMessage(OWNER_CHAT_ID, `💰 Пополнение\nID: ${userId}\nСумма: ${amount}★ + бонус ${bonus}★`).catch(()=>{});
  bot.sendMessage(userId, `✅ Пополнено на ${amount}★ + бонус ${bonus}★`).catch(()=>{});
});

/* ---------- /withdraw ---------- */
app.post('/withdraw', auth, async (req, res) => {
  const { amount } = req.body;
  const u = ensureUser(req.tgUser);
  if (!amount || amount < 15) return res.json({ error: 'Минимум 15★' });
  if (u.bal < amount) return res.json({ error: 'Недостаточно звёзд' });
  u.bal -= amount;
  await bot.sendMessage(OWNER_CHAT_ID, `💸 Заявка на вывод\nПользователь: @${u.username || u.id}\nСумма: ${amount}★\nОтправь подарок/деньги вручную.`).catch(()=>{});
  res.json({ ok: true, bal: u.bal });
});

/* ---------- МИНЫ ---------- */
app.post('/mines/start', auth, (req, res) => {
  const u = ensureUser(req.tgUser);
  const { bet, mines } = req.body;
  const b = Math.floor(bet), m = Math.floor(mines);
  if (!b || b < 5 || b > 5000) return res.json({ error: 'Ставка от 5 до 5000' });
  if (!m || m < 1 || m > 10) return res.json({ error: 'Мин от 1 до 10' });
  if (u.bal < b) return res.json({ error: 'Недостаточно звёзд' });
  u.bal -= b;
  const field = Array(25).fill(false);
  let placed = 0;
  while (placed < m) { const i = crypto.randomInt(25); if (!field[i]) { field[i] = true; placed++; } }
  games[u.id] = { bet: b, mines: m, field, opened: [], mult: 1, active: true };
  res.json({ ok: true, bal: u.bal, mult: 1 });
});

app.post('/mines/open', auth, (req, res) => {
  const u = ensureUser(req.tgUser);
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
    u.bal += win;
    g.active = false;
    res.json({ gem: true, mult: g.mult, bal: u.bal, autoWin: true, win });
    return;
  }
  res.json({ gem: true, mult: g.mult, bal: u.bal });
});

app.post('/mines/cashout', auth, (req, res) => {
  const u = ensureUser(req.tgUser);
  const g = games[u.id];
  if (!g || !g.active) return res.json({ error: 'Игра не активна' });
  if (!g.opened.length) return res.json({ error: 'Откройте хотя бы одну клетку' });
  const win = Math.floor(g.bet * g.mult);
  u.bal += win;
  g.active = false;
  res.json({ ok: true, win, mult: g.mult, bal: u.bal, field: g.field });
});

/* ---------- /start ---------- */
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  const photoUrl = 'https://raw.githubusercontent.com/nezerovgga-commits/jerup/main/file_00000000aabc81f488bdd81c888eb18a.png';
  bot.sendPhoto(chatId, photoUrl, {
    caption: 'Добро пожаловать в JerUp! Нажми «Играй!» внизу, чтобы открыть приложение.'
  }).catch(()=>{});
});

/* ---------- Запуск + установка webhook ---------- */
app.listen(PORT, '0.0.0.0', async () => {
  console.log(`Server running on port ${PORT}`);
  try {
    await bot.setWebHook(`${WEBHOOK_URL}/webhook/${BOT_TOKEN}`);
    console.log('Webhook set successfully');
  } catch (e) {
    console.error('Webhook error:', e.message);
  }
});
