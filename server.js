const express = require('express');
const crypto = require('crypto');
const TelegramBot = require('node-telegram-bot-api');

const app = express();
app.use(express.json());

// CORS
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// ⚠️ Токен (после теста сделай /revoke в @BotFather и замени)
const BOT_TOKEN = '8754357290:AAGMnCUdA-w7KbrrL72qB0V4QoUDhtzZh70';
const OWNER_CHAT_ID = '9071273799';
const PORT = process.env.PORT || 3000;

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

/* ---------- Хранилище ---------- */
const users = {};
const onlineMap = {};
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
  if (!initData || !verifyInitData(initData)) {
    return res.status(403).json({ error: 'Invalid initData' });
  }
  req.tgUser = getUserFromInitData(initData);
  next();
}

/* ---------- /me ---------- */
app.post('/me', auth, (req, res) => {
  const u = req.tgUser;
  if (!users[u.id]) {
    users[u.id] = {
      bal: 0,
      username: u.username || '',
      firstName: u.first_name || 'Игрок',
      photoUrl: u.photo_url || ''
    };
  }
  users[u.id].username = u.username || users[u.id].username;
  users[u.id].firstName = u.first_name || users[u.id].firstName;
  users[u.id].photoUrl = u.photo_url || users[u.id].photoUrl;

  res.json({
    bal: users[u.id].bal,
    username: users[u.id].username,
    firstName: users[u.id].firstName,
    photoUrl: users[u.id].photoUrl
  });
});

/* ---------- /heartbeat и /online ---------- */
app.post('/heartbeat', auth, (req, res) => {
  onlineMap[req.tgUser.id] = Date.now();
  res.json({ ok: true });
});

app.get('/online', (req, res) => {
  const now = Date.now();
  for (const id in onlineMap) {
    if (now - onlineMap[id] > 60000) delete onlineMap[id];
  }
  res.json({ count: Object.keys(onlineMap).length });
});

/* ---------- /create-invoice (Telegram Stars) ---------- */
app.post('/create-invoice', auth, async (req, res) => {
  const { amount } = req.body;
  if (!amount || amount < 10) return res.json({ error: 'Минимум 10★' });

  const u = req.tgUser;
  const payload = `deposit:${u.id}:${amount}:${Date.now()}`;

  try {
    const link = await bot.createInvoiceLink(
      'Пополнение JerUp',
      `Пополнение на ${amount}★ + бонус 5%`,
      payload,
      '',
      'XTR',
      [{ label: `${amount}★`, amount }]
    );
    res.json({ invoiceLink: link });
  } catch (e) {
    console.error(e);
    res.json({ error: 'Ошибка создания счёта' });
  }
});

/* ---------- pre_checkout_query (ОБЯЗАТЕЛЬНО) ---------- */
bot.on('pre_checkout_query', (query) => {
  bot.answerPreCheckoutQuery(query.id, true).catch(() => {});
});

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
  const u = req.tgUser;
  if (!amount || amount < 15) return res.json({ error: 'Минимум 15★' });
  if (!users[u.id] || users[u.id].bal < amount) return res.json({ error: 'Недостаточно звёзд' });

  users[u.id].bal -= amount;

  await bot.sendMessage(
    OWNER_CHAT_ID,
    `💸 Заявка на вывод\nПользователь: @${u.username || u.id}\nСумма: ${amount}★\nОтправь подарок/деньги вручную.`
  ).catch(()=>{});

  res.json({ ok: true });
});

/* ---------- /start ---------- */
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Добро пожаловать в JerUp! Нажми кнопку «Играй!» внизу, чтобы открыть приложение.');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});
