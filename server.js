const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Секреты задаются в Render → Environment Variables
const BOT_TOKEN = process.env.BOT_TOKEN || '8754357290:AAGbz6TFe_zP64Roo9rtudUXWjCnkVsJWhA';
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID || '9071273799';
const PORT = process.env.PORT || 3000;
const WEB_APP_URL = process.env.WEB_APP_URL || '';
const START_PHOTO = 'https://raw.githubusercontent.com/nezerovgga-commits/jerup/main/file_00000000aabc81f488bdd81c888eb18a.png';

const supabase = (SUPABASE_URL && SUPABASE_KEY)
  ? createClient(SUPABASE_URL, SUPABASE_KEY)
  : null;

if (!supabase) console.warn('Supabase not configured, using in-memory fallback');

const memUsers = new Map();
const memGifts = new Map();
const onlineMap = new Map(); // id -> { time: number, room: string }
const games = new Map();
const settledUpgrades = new Map();
const liveEvents = [
  { id: 'init-1', player: 'Артём', source: 'Кейс', item: { name: 'Snow Globe', price: 370, emoji: '🔮', image: 'https://nft.fragment.com/gift/snowglobe-1.medium.jpg' }, at: Date.now() - 40000 },
  { id: 'init-2', player: 'Максим', source: 'Апгрейдер', item: { name: 'Jelly Bunny', price: 480, emoji: '🐰', image: 'https://nft.fragment.com/gift/jellybunny-1.medium.jpg' }, at: Date.now() - 25000 },
  { id: 'init-3', player: 'Даниил', source: 'Кейс', item: { name: 'Candy Cane', price: 500, emoji: '🍭', image: 'https://nft.fragment.com/gift/candycane-1.medium.jpg' }, at: Date.now() - 10000 }
];

const NFT_SLUGS = new Set([
  'snowglobe', 'jellybunny', 'candycane', 'lolpop', 'cookieheart',
  'evileye', 'lovecandle', 'crystalball', 'toybear', 'signetring',
  'diamondring', 'sharptongue', 'vintagecigar', 'swisswatch',
  'perfurmbottle', 'perfumebottle', 'nailbracelet', 'astralshard',
  'magicpotion', 'heroichelmet', 'scaredcat', 'durovscap', 'plushpepe',
  'bowtie', 'hypnolollipop', 'easteregg', 'gingercookie', 'santahat',
  'partysparkler', 'eternalrose', 'genielamp', 'lowrider', 'jollychimp',
  'iongem', 'preciouspeach', 'heartlocket'
]);

const STANDARD_SLUGS = new Set([
  'heart', 'bear', 'gift', 'rose', 'cake', 'bouquet',
  'rocket', 'champagne', 'trophy', 'ring', 'diamond'
]);

function catalogSlug(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw.startsWith('standard-')) return raw.slice(9);
  return raw;
}

function giftImage(slug) {
  const normalized = catalogSlug(slug);
  return NFT_SLUGS.has(normalized)
    ? `https://nft.fragment.com/gift/${normalized}-1.medium.jpg`
    : '';
}

function parseInitData(raw) {
  try {
    const p = new URLSearchParams(raw || '');
    const u = p.get('user');
    return u ? JSON.parse(u) : null;
  } catch {
    return null;
  }
}

function authFromBody(body = {}) {
  const u = parseInitData(body.initData || body.init_data);
  if (u && u.id) {
    const firstName = u.first_name || '';
    const lastName = u.last_name || '';
    const name = [firstName, lastName].filter(Boolean).join(' ') || (u.username ? `@${u.username}` : 'Игрок');
    return {
      id: Number(u.id),
      name,
      firstName: firstName || name,
      username: u.username || '',
      photoUrl: u.photo_url || ''
    };
  }
  if (body.userId) {
    return {
      id: Number(body.userId),
      name: body.name || body.firstName || 'Игрок',
      firstName: body.firstName || body.name || 'Игрок',
      username: body.username || '',
      photoUrl: body.photoUrl || ''
    };
  }
  const err = new Error('auth required');
  err.status = 401;
  throw err;
}

function touchOnline(userId, room = 'menu') {
  const targetRoom = ['menu', 'mines', 'upgrade'].includes(room) ? room : 'menu';
  onlineMap.set(userId, { time: Date.now(), room: targetRoom });
}

/* БАЗА ДАННЫХ */
async function dbGetUser(id) {
  if (!supabase) return memUsers.get(id) || null;
  const { data, error } = await supabase.from('users').select('*').eq('id', id).maybeSingle();
  if (error) console.error('dbGetUser:', error.message);
  return data;
}

async function dbCreateUser(id) {
  if (!supabase) {
    const u = { id, balance: 0 };
    memUsers.set(id, u);
    return u;
  }
  const { data, error } = await supabase.from('users').insert({ id, balance: 0 }).select().single();
  if (error) console.error('dbCreateUser:', error.message);
  return data;
}

async function getOrCreateUser(id) {
  let u = await dbGetUser(id);
  if (!u) u = await dbCreateUser(id);
  return { id: Number(u.id), balance: Number(u.balance || 0) };
}

async function setBalance(id, balance) {
  if (!supabase) {
    const u = memUsers.get(id) || { id };
    u.balance = balance;
    memUsers.set(id, u);
    return;
  }
  const { error } = await supabase.from('users').update({ balance }).eq('id', id);
  if (error) console.error('setBalance:', error.message);
}

async function addBalance(id, delta) {
  const u = await getOrCreateUser(id);
  const nextBalance = Math.max(0, u.balance + delta);
  await setBalance(id, nextBalance);
  return nextBalance;
}

async function getGiftCount(userId, slug) {
  const normalized = catalogSlug(slug);
  if (!supabase) return memGifts.get(`${userId}:${normalized}`) || 0;
  const { data, error } = await supabase
    .from('gifts')
    .select('count')
    .eq('user_id', userId)
    .eq('slug', normalized)
    .maybeSingle();
  if (error) console.error('getGiftCount:', error.message);
  return Number(data?.count || 0);
}

async function setGiftCount(userId, slug, count) {
  const normalized = catalogSlug(slug);
  if (!supabase) {
    if (count <= 0) memGifts.delete(`${userId}:${normalized}`);
    else memGifts.set(`${userId}:${normalized}`, count);
    return;
  }
  if (count <= 0) {
    const { error } = await supabase.from('gifts').delete().eq('user_id', userId).eq('slug', normalized);
    if (error) console.error('setGiftCount delete:', error.message);
  } else {
    const { error } = await supabase.from('gifts').upsert({ user_id: userId, slug: normalized, count }, { onConflict: 'user_id,slug' });
    if (error) console.error('setGiftCount upsert:', error.message);
  }
}

async function addGift(userId, slug, delta = 1) {
  const normalized = catalogSlug(slug);
  const nextCount = Math.max(0, (await getGiftCount(userId, normalized)) + delta);
  await setGiftCount(userId, normalized, nextCount);
  return nextCount;
}

async function getInventoryRows(userId) {
  if (!supabase) {
    const out = [];
    for (const [key, count] of memGifts.entries()) {
      const [uid, slug] = key.split(':');
      if (Number(uid) === Number(userId) && count > 0) {
        out.push({ user_id: userId, slug, count });
      }
    }
    return out;
  }
  const { data, error } = await supabase
    .from('gifts')
    .select('*')
    .eq('user_id', userId)
    .gt('count', 0)
    .order('slug');
  if (error) console.error('getInventoryRows:', error.message);
  return data || [];
}

function pushLive(player, source, item) {
  liveEvents.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    player: player || 'Игрок',
    source: source || 'Игра',
    item: {
      slug: item.slug || 'gift',
      name: item.name || 'Подарок',
      price: item.price || 15,
      emoji: item.emoji || '🎁',
      image: item.image || giftImage(item.slug)
    },
    at: Date.now()
  });
  if (liveEvents.length > 50) liveEvents.length = 50;
}

async function tgApi(method, payload) {
  if (!BOT_TOKEN) return null;
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return r.json().catch(() => null);
}

/* КАТАЛОГ И КЕЙСЫ */
const UPGRADE_CATALOG = [
  { slug: 'heart', name: 'Сердце', price: 15, emoji: '❤️' },
  { slug: 'bear', name: 'Медведь', price: 15, emoji: '🧸' },
  { slug: 'gift', name: 'Подарок', price: 25, emoji: '🎁' },
  { slug: 'rose', name: 'Роза', price: 25, emoji: '🌹' },
  { slug: 'cake', name: 'Торт', price: 50, emoji: '🎂' },
  { slug: 'bouquet', name: 'Букет', price: 50, emoji: '💐' },
  { slug: 'rocket', name: 'Ракета', price: 50, emoji: '🚀' },
  { slug: 'champagne', name: 'Шампанское', price: 50, emoji: '🍾' },
  { slug: 'trophy', name: 'Кубок', price: 100, emoji: '🏆' },
  { slug: 'ring', name: 'Кольцо', price: 100, emoji: '💍' },
  { slug: 'diamond', name: 'Алмаз', price: 100, emoji: '💎' },
  { slug: 'snowglobe', name: 'Snow Globe', price: 370, emoji: '🔮' },
  { slug: 'jellybunny', name: 'Jelly Bunny', price: 480, emoji: '🐰' },
  { slug: 'candycane', name: 'Candy Cane', price: 500, emoji: '🍭' },
  { slug: 'lolpop', name: 'Lol Pop', price: 540, emoji: '🍭' },
  { slug: 'cookieheart', name: 'Cookie Heart', price: 630, emoji: '💝' },
  { slug: 'evileye', name: 'Evil Eye', price: 900, emoji: '👁️' },
  { slug: 'lovecandle', name: 'Love Candle', price: 1100, emoji: '🕯️' },
  { slug: 'crystalball', name: 'Crystal Ball', price: 1300, emoji: '🔮' },
  { slug: 'toybear', name: 'Toy Bear', price: 3370, emoji: '🧸' },
  { slug: 'signetring', name: 'Signet Ring', price: 3500, emoji: '💍' },
  { slug: 'diamondring', name: 'Diamond Ring', price: 3600, emoji: '💎' },
  { slug: 'sharptongue', name: 'Sharp Tongue', price: 4500, emoji: '🔪' },
  { slug: 'vintagecigar', name: 'Vintage Cigar', price: 4500, emoji: '🚬' },
  { slug: 'swisswatch', name: 'Swiss Watch', price: 4700, emoji: '⌚' },
  { slug: 'perfumebottle', name: 'Perfume Bottle', price: 7200, emoji: '🧴' },
  { slug: 'nailbracelet', name: 'Nail Bracelet', price: 12000, emoji: '📿' },
  { slug: 'astralshard', name: 'Astral Shard', price: 12500, emoji: '💠' },
  { slug: 'magicpotion', name: 'Magic Potion', price: 13480, emoji: '🧪' },
  { slug: 'heroichelmet', name: 'Heroic Helmet', price: 17600, emoji: '⛑️' },
  { slug: 'scaredcat', name: 'Scared Cat', price: 24000, emoji: '🐱' },
  { slug: 'durovscap', name: 'Durov’s Cap', price: 38000, emoji: '🧢' },
  { slug: 'plushpepe', name: 'Plush Pepe', price: 350000, emoji: '🐸' },
  { slug: 'bowtie', name: 'Bow Tie', price: 150, emoji: '👔' },
  { slug: 'hypnolollipop', name: 'Hypno Lollipop', price: 200, emoji: '🍭' },
  { slug: 'easteregg', name: 'Easter Egg', price: 250, emoji: '🥚' },
  { slug: 'gingercookie', name: 'Ginger Cookie', price: 400, emoji: '🍪' },
  { slug: 'santahat', name: 'Santa Hat', price: 600, emoji: '🎅' },
  { slug: 'partysparkler', name: 'Party Sparkler', price: 850, emoji: '✨' },
  { slug: 'eternalrose', name: 'Eternal Rose', price: 2500, emoji: '🌹' },
  { slug: 'genielamp', name: 'Genie Lamp', price: 10000, emoji: '🧞' },
  { slug: 'lowrider', name: 'Low Rider', price: 20000, emoji: '🚗' },
  { slug: 'jollychimp', name: 'Jolly Chimp', price: 35000, emoji: '🐒' },
  { slug: 'iongem', name: 'Ion Gem', price: 75000, emoji: '💎' },
  { slug: 'preciouspeach', name: 'Precious Peach', price: 150000, emoji: '🍑' },
  { slug: 'heartlocket', name: 'Heart Locket', price: 350000, emoji: '💝' }
];
const CATALOG_MAP = new Map(UPGRADE_CATALOG.map(x => [x.slug, x]));

const CASES = [
  { id: 'pocket', name: 'Подарочный старт', price: 24, drops: [{ k: 'heart', w: 2500 }, { k: 'bear', w: 2500 }, { k: 'gift', w: 2500 }, { k: 'rose', w: 2490 }, { k: 'snowglobe', w: 10 }] },
  { id: 'frost', name: 'Мороз', price: 62, drops: [{ k: 'heart', w: 1000 }, { k: 'bear', w: 1000 }, { k: 'gift', w: 1000 }, { k: 'rose', w: 1000 }, { k: 'cake', w: 1000 }, { k: 'snowglobe', w: 2000 }, { k: 'jellybunny', w: 1500 }, { k: 'candycane', w: 1500 }] },
  { id: 'arctic', name: 'Арктика', price: 105, drops: [{ k: 'snowglobe', w: 2800 }, { k: 'jellybunny', w: 2300 }, { k: 'candycane', w: 1800 }, { k: 'lolpop', w: 1500 }, { k: 'cookieheart', w: 1000 }, { k: 'evileye', w: 500 }, { k: 'magicpotion', w: 100 }] },
  { id: 'pepe', name: 'Плюшевый джекпот', price: 95000, drops: [{ k: 'plushpepe', w: 1500 }, { k: 'durovscap', w: 1800 }, { k: 'scaredcat', w: 1800 }, { k: 'heroichelmet', w: 1500 }, { k: 'astralshard', w: 1300 }, { k: 'magicpotion', w: 900 }, { k: 'nailbracelet', w: 700 }, { k: 'swisswatch', w: 500 }] }
];

function rollDrop(def) {
  const total = def.drops.reduce((s, d) => s + d.w, 0);
  let r = Math.random() * total;
  for (const d of def.drops) {
    r -= d.w;
    if (r <= 0) return d;
  }
  return def.drops[def.drops.length - 1];
}

function dropMeta(d) {
  if (d.stars) {
    return {
      id: `star_${d.stars}`,
      slug: 'stars',
      name: `${d.stars} ⭐`,
      emoji: '⭐',
      image: '',
      stars: d.stars,
      price: d.stars
    };
  }
  const m = CATALOG_MAP.get(d.k) || { slug: d.k, name: d.k, emoji: '🎁', price: 0 };
  return {
    id: STANDARD_SLUGS.has(m.slug) ? `standard-${m.slug}` : m.slug,
    slug: m.slug,
    name: m.name,
    emoji: m.emoji,
    image: giftImage(m.slug),
    price: m.price
  };
}

function combo(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

function minesMultiplier(opened, mines) {
  if (opened <= 0) return 1;
  return Math.max(1, Math.floor((combo(25, opened) / combo(25 - mines, opened)) * 0.97 * 100) / 100);
}

/* МАРШРУТЫ API */
app.get('/', (req, res) => res.json({ ok: true, service: 'JerUp' }));

app.get('/live', (req, res) => {
  res.json({ ok: true, events: liveEvents.slice(0, 30) });
});

app.get('/online', (req, res) => {
  const now = Date.now();
  let count = 0;
  let minesCount = 0;
  let upgCount = 0;

  for (const [k, v] of onlineMap.entries()) {
    if (now - v.time > 60000) {
      onlineMap.delete(k);
    } else {
      count++;
      if (v.room === 'mines') minesCount++;
      else if (v.room === 'upgrade') upgCount++;
    }
  }

  // Минимальная видимость онлайна
  res.json({
    ok: true,
    count,
    minesCount: Math.max(minesCount, count > 0 ? 1 : 0),
    upgCount: Math.max(upgCount, count > 0 ? 1 : 0)
  });
});

app.post('/me', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const user = await getOrCreateUser(auth.id);
    touchOnline(auth.id, req.body.room || 'menu');

    const profile = {
      id: auth.id,
      name: auth.name,
      firstName: auth.firstName,
      username: auth.username,
      photoUrl: auth.photoUrl
    };

    res.json({
      ok: true,
      user: profile,
      firstName: profile.firstName,
      username: profile.username,
      photoUrl: profile.photoUrl,
      balance: user.balance,
      bal: user.balance
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/heartbeat', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    touchOnline(auth.id, req.body.room || 'menu');
    if (supabase) {
      await supabase.from('users').update({ last_seen: new Date().toISOString() }).eq('id', auth.id);
    }
    const user = await getOrCreateUser(auth.id);
    res.json({ ok: true, balance: user.balance, bal: user.balance });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/create-invoice', async (req, res) => {
  try {
    authFromBody(req.body);
    const amount = Math.floor(Number(req.body.amount || 0));
    if (!amount || amount <= 0) {
      return res.status(400).json({ ok: false, error: 'bad amount' });
    }
    const data = await tgApi('createInvoiceLink', {
      title: 'JerUp Stars',
      description: `Пополнение на ${amount} ⭐`,
      currency: 'XTR',
      payload: `jerup_${Date.now()}`,
      prices: [{ label: 'Stars', amount }]
    });
    if (!data?.result) {
      return res.status(500).json({ ok: false, error: data?.description || 'invoice failed' });
    }
    res.json({ ok: true, invoice_link: data.result, invoiceLink: data.result });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/withdraw', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const amount = Math.floor(Number(req.body.amount || 0));
    if (!amount || amount <= 0) return res.status(400).json({ ok: false, error: 'bad amount' });
    const user = await getOrCreateUser(auth.id);
    if (user.balance < amount) return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });

    const balance = await addBalance(auth.id, -amount);
    res.json({ ok: true, balance, bal: balance, amount });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

/* МИНЫ */
app.post('/mines/start', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    touchOnline(auth.id, 'mines');
    const bet = Math.floor(Number(req.body.bet || 0));
    const mines = Math.min(10, Math.max(1, Math.floor(Number(req.body.mines || 3))));
    if (!bet || bet <= 0) return res.status(400).json({ ok: false, error: 'bad bet' });

    const user = await getOrCreateUser(auth.id);
    if (user.balance < bet) return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });

    const balance = await addBalance(auth.id, -bet);
    const positions = new Set();
    while (positions.size < mines) positions.add(Math.floor(Math.random() * 25));

    const id = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    games.set(id, { id, userId: auth.id, bet, mines, positions, opened: 0, openedSet: new Set(), active: true });

    res.json({ ok: true, gameId: id, bet, mines, opened: 0, multiplier: 1, balance, bal: balance });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/mines/open', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    touchOnline(auth.id, 'mines');
    const g = games.get(req.body.gameId);
    if (!g || !g.active || g.userId !== auth.id) return res.status(404).json({ ok: false, error: 'Игра не найдена' });

    const index = Math.floor(Number(req.body.index ?? req.body.cell));
    if (index < 0 || index > 24 || g.openedSet.has(index)) return res.status(400).json({ ok: false, error: 'bad tile' });

    g.openedSet.add(index);
    const user = await getOrCreateUser(auth.id);

    if (g.positions.has(index)) {
      g.active = false;
      return res.json({ ok: true, bomb: true, boom: true, gameOver: true, opened: g.opened, multiplier: 0, balance: user.balance, bal: user.balance });
    }

    g.opened++;
    const mult = minesMultiplier(g.opened, g.mines);
    res.json({ ok: true, bomb: false, boom: false, opened: g.opened, multiplier: mult, mult, balance: user.balance, bal: user.balance });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/mines/cashout', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    touchOnline(auth.id, 'mines');
    const g = games.get(req.body.gameId);
    if (!g || !g.active || g.userId !== auth.id) return res.status(404).json({ ok: false, error: 'Игра не найдена' });
    if (g.opened <= 0) return res.status(400).json({ ok: false, error: 'Откройте клетку сначала' });

    const mult = minesMultiplier(g.opened, g.mines);
    const payout = Math.floor(g.bet * mult);
    g.active = false;

    const balance = await addBalance(auth.id, payout);
    res.json({ ok: true, payout, win: payout, multiplier: mult, mult, balance, bal: balance });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

/* КЕЙСЫ */
app.post('/cases/open', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    touchOnline(auth.id, 'menu');
    const def = CASES.find(c => c.id === (req.body.caseId || req.body.id));
    if (!def) return res.status(400).json({ ok: false, error: 'Кейс не найден' });

    const count = Math.min(5, Math.max(1, Math.floor(Number(req.body.count || 1))));
    const user = await getOrCreateUser(auth.id);
    if (user.balance < def.price * count) return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });

    await addBalance(auth.id, -def.price * count);
    const drops = [];

    for (let i = 0; i < count; i++) {
      const d = rollDrop(def);
      const meta = dropMeta(d);
      if (d.stars) {
        await addBalance(auth.id, d.stars);
      } else {
        await addGift(auth.id, d.k, 1);
      }
      drops.push(meta);
      pushLive(auth.firstName || auth.name, 'Кейс', meta);
    }

    const balance = (await getOrCreateUser(auth.id)).balance;
    res.json({
      ok: true,
      caseId: def.id,
      price: def.price,
      count,
      drops,
      drop: drops[0],
      prize: drops[0],
      balance,
      bal: balance
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

/* АПГРЕЙДЕР */
app.post('/upgrade/start', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    touchOnline(auth.id, 'upgrade');

    const targetSlug = catalogSlug(req.body.targetSlug || req.body.target || '');
    const target = CATALOG_MAP.get(targetSlug);
    if (!target) return res.status(400).json({ ok: false, error: 'target not found' });

    let stakeValue = 0;
    let stakeSlug = catalogSlug(req.body.stakeSlug || req.body.stakeGiftSlug || '');
    const giftStake = req.body.stakeType === 'gift' || Boolean(stakeSlug);

    if (giftStake) {
      if (!stakeSlug) return res.status(400).json({ ok: false, error: 'stake gift required' });
      const stakeGift = CATALOG_MAP.get(stakeSlug);
      if (!stakeGift) return res.status(400).json({ ok: false, error: 'stake gift not found' });
      if ((await getGiftCount(auth.id, stakeSlug)) < 1) {
        return res.status(400).json({ ok: false, error: 'Подарка нет в инвентаре' });
      }
      stakeValue = stakeGift.price;
    } else {
      stakeValue = Math.floor(Number(req.body.stakeAmount || req.body.bet || 0));
      if (!stakeValue || stakeValue <= 0) return res.status(400).json({ ok: false, error: 'bad stake' });
      const user = await getOrCreateUser(auth.id);
      if (user.balance < stakeValue) return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });
    }

    if (target.price <= stakeValue) {
      return res.status(400).json({ ok: false, error: 'Цель должна быть дороже ставки' });
    }

    // Списание ставки
    if (giftStake) {
      await addGift(auth.id, stakeSlug, -1);
    } else {
      await addBalance(auth.id, -stakeValue);
    }

    const chancePercent = (stakeValue / target.price) * 100;
    const win = Math.random() < stakeValue / target.price;
    let prize = null;

    if (win) {
      prize = {
        slug: target.slug,
        name: target.name,
        price: target.price,
        emoji: target.emoji,
        image: giftImage(target.slug)
      };
      await addGift(auth.id, target.slug, 1);
      pushLive(auth.firstName || auth.name, 'Апгрейдер', prize);
    }

    const balance = (await getOrCreateUser(auth.id)).balance;
    res.json({
      ok: true,
      win,
      chance: chancePercent,
      prize,
      target,
      stakeValue,
      balance,
      bal: balance
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

/* ИНВЕНТАРЬ */
app.post('/inventory', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const rows = await getInventoryRows(auth.id);
    const items = [];

    for (const row of rows) {
      const slug = catalogSlug(row.slug);
      const meta = CATALOG_MAP.get(slug);
      if (!meta) continue;
      const count = Math.max(0, Math.floor(Number(row.count || 0)));
      const rowId = row.id == null ? slug : String(row.id);
      for (let i = 0; i < count; i++) {
        items.push({
          id: `${rowId}:${i}`,
          slug,
          name: meta.name,
          emoji: meta.emoji,
          image: giftImage(slug),
          price: meta.price
        });
      }
    }
    res.json({ ok: true, items });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/inventory/sell', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    let slug = catalogSlug(req.body.slug || req.body.itemSlug || '');

    // Если передан ID формата rowId:index
    if (!slug && req.body.itemId) {
      slug = catalogSlug(String(req.body.itemId).split(':')[0]);
    }

    const meta = CATALOG_MAP.get(slug);
    if (!meta) return res.status(400).json({ ok: false, error: 'Предмет не найден' });

    if ((await getGiftCount(auth.id, slug)) < 1) {
      return res.status(400).json({ ok: false, error: 'Подарка нет в инвентаре' });
    }

    await addGift(auth.id, slug, -1);
    const balance = await addBalance(auth.id, meta.price);

    res.json({
      ok: true,
      slug,
      amount: meta.price,
      sellPrice: meta.price,
      balance,
      bal: balance
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  const msg = req.body?.message;
  if (msg?.text?.startsWith('/start') && WEB_APP_URL) {
    await tgApi('sendPhoto', {
      chat_id: msg.chat.id,
      photo: START_PHOTO,
      caption: 'JerUp — мины, апгрейдер и кейсы',
      reply_markup: {
        inline_keyboard: [[{ text: '🚀 Открыть JerUp', web_app: { url: WEB_APP_URL } }]]
      }
    });
  }
});

app.listen(PORT, () => console.log('JerUp server running on port', PORT));
