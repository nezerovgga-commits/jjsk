require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = '8754357290:AAGbz6TFe_zP64Roo9rtudUXWjCnkVsJWhA';
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || '';

let supabase = null;
if (SUPABASE_URL && SUPABASE_KEY) {
  try {
    supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    console.log('[Supabase] Подключено');
  } catch (err) {
    console.warn('[Supabase] Ошибка инициализации, используем in-memory');
  }
}

/* ==========================================================================
   КАТАЛОГ ПОДАРКОВ И ЦЕН
   ========================================================================== */
const GIFTS = [
  { slug: 'snowglobe',   name: 'Snow Globe',   price: 25,    image: 'https://nft.fragment.com/gift/snowglobe-1.medium.jpg' },
  { slug: 'candycane',   name: 'Candy Cane',   price: 50,    image: 'https://nft.fragment.com/gift/candycane-1.medium.jpg' },
  { slug: 'lolpop',      name: 'Lol Pop',      price: 100,   image: 'https://nft.fragment.com/gift/lolpop-1.medium.jpg' },
  { slug: 'magicpotion', name: 'Magic Potion', price: 250,   image: 'https://nft.fragment.com/gift/magicpotion-1.medium.jpg' },
  { slug: 'cookie',      name: 'Ginger Cookie',price: 500,   image: 'https://nft.fragment.com/gift/cookie-1.medium.jpg' },
  { slug: 'bear',        name: 'Winter Bear',  price: 2500,  image: 'https://nft.fragment.com/gift/bear-1.medium.jpg' },
  { slug: 'plushpepe',   name: 'Plush Pepe',   price: 35000, image: 'https://nft.fragment.com/gift/plushpepe-1.medium.jpg' }
];

function getGift(slug) {
  const norm = String(slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return GIFTS.find(g => g.slug === norm) || GIFTS[0];
}

/* ==========================================================================
   ХРАНИЛИЩЕ В ПАМЯТИ (ДЛЯ БЫСТРОДЕЙСТВИЯ И РЕЗЕРВА)
   ========================================================================== */
const memUsers = new Map();
const memGames = new Map(); // Mines sessions
const onlineMap = new Map(); // uid -> { time, room }

// Live-лента выигрышей (хранит последние 40 записей)
const liveEvents = [
  { player: 'Алексей', avatar: 'https://via.placeholder.com/24', item: GIFTS[0], stars: 25 },
  { player: 'Данил', avatar: 'https://via.placeholder.com/24', item: GIFTS[1], stars: 50 },
  { player: 'София', avatar: 'https://via.placeholder.com/24', item: GIFTS[2], stars: 100 },
  { player: 'Влад', avatar: 'https://via.placeholder.com/24', item: GIFTS[6], stars: 35000 }
];

function pushLive(player, item) {
  liveEvents.unshift({
    player: player || 'Игрок',
    avatar: 'https://via.placeholder.com/24',
    item: item,
    stars: item.price || 0,
    time: Date.now()
  });
  if (liveEvents.length > 40) liveEvents.pop();
}

async function getUser(id) {
  const uid = Number(id);
  if (!memUsers.has(uid)) {
    memUsers.set(uid, {
      id: uid,
      balance: 1000,
      inventory: [
        { id: 'item_' + Date.now(), ...GIFTS[6] } // Plush Pepe на старте для теста
      ]
    });
  }
  return memUsers.get(uid);
}

/* ==========================================================================
   ОНЛАЙН И СЕРДЦЕБИЕНИЕ (ЧИСТАЯ СТРОГАЯ ЛОГИКА)
   ========================================================================== */
app.post('/heartbeat', (req, res) => {
  const { userId, room } = req.body;
  if (userId) {
    onlineMap.set(Number(userId), {
      time: Date.now(),
      room: String(room || 'menu').toLowerCase()
    });
  }
  res.json({ ok: true });
});

app.get('/online', (req, res) => {
  const now = Date.now();
  let minesCount = 0;
  let upgCount = 0;

  // Очищаем сессии старше 60 секунд
  for (const [uid, sess] of onlineMap.entries()) {
    if (now - sess.time > 60000) {
      onlineMap.delete(uid);
      continue;
    }
    // Считаем строго тех, кто реально в Минах или в Апгрейдере
    if (sess.room === 'mines') minesCount++;
    if (sess.room === 'upgrade') upgCount++;
  }

  const total = Math.max(1, onlineMap.size);

  res.json({
    ok: true,
    count: total,
    minesCount, // Если никто не нажал "Играть в мины" - тут будет ровно 0
    upgCount    // Если никто не в апгрейдере - тут будет ровно 0
  });
});

app.get('/live', (req, res) => {
  res.json({ ok: true, events: liveEvents });
});

app.get('/user/:id', async (req, res) => {
  const u = await getUser(req.params.id);
  res.json({ ok: true, user: u });
});

/* ==========================================================================
   ИНВЕНТАРЬ (ПРОДАЖА)
   ========================================================================== */
app.post('/inventory/sell', async (req, res) => {
  const { userId, itemId } = req.body;
  const u = await getUser(userId);
  if (!u) return res.status(404).json({ ok: false, error: 'User not found' });

  const idx = u.inventory.findIndex(it => (it.id && it.id === itemId) || it.slug === itemId);
  if (idx === -1) return res.status(400).json({ ok: false, error: 'Предмет не найден' });

  const item = u.inventory[idx];
  const g = getGift(item.slug || item.id);
  const price = item.price || item.stars || g.price;

  u.inventory.splice(idx, 1);
  u.balance += price;

  res.json({
    ok: true,
    balance: u.balance,
    soldPrice: price,
    inventory: u.inventory
  });
});

app.post('/inventory/sell-all', async (req, res) => {
  const { userId } = req.body;
  const u = await getUser(userId);
  if (!u) return res.status(404).json({ ok: false, error: 'User not found' });

  let total = 0;
  for (const it of u.inventory) {
    const g = getGift(it.slug || it.id);
    total += (it.price || it.stars || g.price);
  }

  u.inventory = [];
  u.balance += total;

  res.json({
    ok: true,
    balance: u.balance,
    totalGained: total
  });
});

/* ==========================================================================
   КЕЙСЫ
   ========================================================================== */
app.post('/cases/open', async (req, res) => {
  const { userId, caseId } = req.body;
  const u = await getUser(userId);

  const costs = {
    case_start: 24,
    case_frost: 62,
    case_arctic: 105,
    case_pepe: 95000
  };

  const cost = costs[caseId] || 24;
  if (u.balance < cost) {
    return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });
  }

  u.balance -= cost;

  // Выбор дропа
  let wonGift = GIFTS[0];
  if (caseId === 'case_pepe') wonGift = GIFTS[6]; // Plush Pepe
  else if (caseId === 'case_arctic') wonGift = Math.random() > 0.5 ? GIFTS[2] : GIFTS[3];
  else if (caseId === 'case_frost') wonGift = Math.random() > 0.4 ? GIFTS[1] : GIFTS[0];

  const newItem = {
    id: 'gift_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    ...wonGift
  };

  u.inventory.push(newItem);
  pushLive('Игрок', wonGift);

  res.json({
    ok: true,
    gift: newItem,
    balance: u.balance,
    user: u
  });
});

/* ==========================================================================
   МИНИ-ИГРА: МИНЫ
   ========================================================================== */
app.post('/mines/start', async (req, res) => {
  const { userId, bet, mines } = req.body;
  const u = await getUser(userId);
  const betVal = Math.max(1, Number(bet) || 10);

  if (u.balance < betVal) return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });

  u.balance -= betVal;

  // Генерируем поле с минами
  const bombCount = Math.min(24, Math.max(1, Number(mines) || 3));
  const bombs = new Set();
  while (bombs.size < bombCount) {
    bombs.add(Math.floor(Math.random() * 25));
  }

  memGames.set(Number(userId), {
    bet: betVal,
    bombs: Array.from(bombs),
    steps: 0,
    alive: true
  });

  res.json({ ok: true, balance: u.balance });
});

app.post('/mines/step', async (req, res) => {
  const { userId, tile } = req.body;
  const game = memGames.get(Number(userId));
  if (!game || !game.alive) return res.status(400).json({ ok: false, error: 'Игра не начата' });

  if (game.bombs.includes(Number(tile))) {
    game.alive = false;
    return res.json({ ok: true, status: 'hit' });
  }

  game.steps++;
  const mult = Number((1 + game.steps * 0.28).toFixed(2));
  const payout = Math.floor(game.bet * mult);

  res.json({ ok: true, status: 'gem', mult, payout });
});

app.post('/mines/cashout', async (req, res) => {
  const { userId } = req.body;
  const u = await getUser(userId);
  const game = memGames.get(Number(userId));
  if (!game || !game.alive) return res.status(400).json({ ok: false, error: 'Нечего забирать' });

  const mult = Number((1 + game.steps * 0.28).toFixed(2));
  const won = Math.floor(game.bet * mult);

  u.balance += won;
  game.alive = false;

  res.json({ ok: true, won, balance: u.balance });
});

/* ==========================================================================
   МИНИ-ИГРА: АПГРЕЙДЕР
   ========================================================================== */
app.post('/upgrade/roll', async (req, res) => {
  const { userId, bet, targetSlug } = req.body;
  const u = await getUser(userId);
  const betVal = Math.max(1, Number(bet) || 1);

  if (u.balance < betVal) return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });

  const targetGift = getGift(targetSlug);
  const chance = Math.min(95, Math.max(1, Math.floor((betVal / targetGift.price) * 100)));

  u.balance -= betVal;

  const roll = Math.random() * 100;
  const won = roll <= chance;

  let rewardItem = null;
  if (won) {
    rewardItem = {
      id: 'upg_' + Date.now(),
      ...targetGift
    };
    u.inventory.push(rewardItem);
    pushLive('Игрок', targetGift);
  }

  res.json({
    ok: true,
    won,
    reward: rewardItem,
    balance: u.balance,
    inventory: u.inventory
  });
});

/* ==========================================================================
   ПЛАТЕЖИ TELEGRAM STARS
   ========================================================================== */
app.post('/pay/create', async (req, res) => {
  const { userId, stars } = req.body;
  const amount = parseInt(stars, 10);
  if (!amount || amount <= 0) return res.status(400).json({ ok: false, error: 'Неверная сумма' });

  if (!BOT_TOKEN) {
    return res.json({ ok: false, error: 'BOT_TOKEN не настроен на сервере' });
  }

  try {
    const tgRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/createInvoiceLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Пополнение баланса JerUp',
        description: `Покупка ${amount} звёзд`,
        payload: JSON.stringify({ userId, stars: amount }),
        currency: 'XTR',
        prices: [{ label: `${amount} Stars`, amount }]
      })
    });
    const data = await tgRes.json();
    if (data.ok) {
      res.json({ ok: true, invoiceLink: data.result });
    } else {
      res.status(500).json({ ok: false, error: data.description });
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`[JerUp Server] Запущен на порту ${PORT}`);
});
