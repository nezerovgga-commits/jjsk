const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Секреты задаются в Render → Environment Variables.
const BOT_TOKEN = '8754357290:AAGbz6TFe_zP64Roo9rtudUXWjCnkVsJWhA';
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID || '9071273799';
const PORT = process.env.PORT || 3000;
const WEB_APP_URL = process.env.WEB_APP_URL || '';
const START_PHOTO = 'https://raw.githubusercontent.com/nezerovgga-commits/jerup/main/file_00000000aabc81f488bdd81c888eb18a.png';

const supabase = SUPABASE_URL && SUPABASE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_KEY)
  : null;

if (!supabase) console.warn('Supabase not configured, using in-memory fallback');

const memUsers = new Map();
const memGifts = new Map();
const onlineMap = new Map();
const games = new Map();
const settledUpgrades = new Map();
const liveEvents = [];

const NFT_SLUGS = new Set([
  'snowglobe', 'jellybunny', 'candycane', 'lolpop', 'cookieheart',
  'evileye', 'lovecandle', 'crystalball', 'toybear', 'signetring',
  'diamondring', 'sharptongue', 'vintagecigar', 'swisswatch',
  'perfurmbottle', 'perfumebottle', 'nailbracelet', 'astralshard',
  'magicpotion', 'heroichelmet', 'scaredcat', 'durovscap', 'plushpepe'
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
    const name = [firstName, lastName].filter(Boolean).join(' ')
      || (u.username ? `@${u.username}` : 'Игрок');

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

async function dbGetUser(id) {
  if (!supabase) return memUsers.get(id) || null;

  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) console.error('dbGetUser:', error.message);
  return data;
}

async function dbCreateUser(id) {
  if (!supabase) {
    const u = { id, balance: 0 };
    memUsers.set(id, u);
    return u;
  }

  const { data, error } = await supabase
    .from('users')
    .insert({ id, balance: 0 })
    .select()
    .single();

  if (error) console.error('dbCreateUser:', error.message);
  return data;
}

async function getOrCreateUser(id) {
  let u = await dbGetUser(id);
  if (!u) u = await dbCreateUser(id);

  return {
    id: Number(u.id),
    balance: Number(u.balance || 0)
  };
}

async function setBalance(id, balance) {
  if (!supabase) {
    const u = memUsers.get(id) || { id };
    u.balance = balance;
    memUsers.set(id, u);
    return;
  }

  const { error } = await supabase
    .from('users')
    .update({ balance })
    .eq('id', id);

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

  if (!supabase) {
    return memGifts.get(`${userId}:${normalized}`) || 0;
  }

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
    if (count <= 0) {
      memGifts.delete(`${userId}:${normalized}`);
    } else {
      memGifts.set(`${userId}:${normalized}`, count);
    }
    return;
  }

  if (count <= 0) {
    const { error } = await supabase
      .from('gifts')
      .delete()
      .eq('user_id', userId)
      .eq('slug', normalized);

    if (error) console.error('setGiftCount delete:', error.message);
  } else {
    const { error } = await supabase
      .from('gifts')
      .upsert(
        { user_id: userId, slug: normalized, count },
        { onConflict: 'user_id,slug' }
      );

    if (error) console.error('setGiftCount upsert:', error.message);
  }
}

async function addGift(userId, slug, delta = 1) {
  const normalized = catalogSlug(slug);
  const nextCount = Math.max(0, await getGiftCount(userId, normalized) + delta);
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
    source,
    item,
    at: Date.now()
  });

  if (liveEvents.length > 60) liveEvents.length = 60;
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
  { id: 'mix', name: 'Тёплый набор', price: 48, drops: [{ k: 'rose', w: 2000 }, { k: 'cake', w: 2000 }, { k: 'bouquet', w: 2000 }, { k: 'rocket', w: 2000 }, { k: 'champagne', w: 1990 }, { k: 'jellybunny', w: 10 }] },
  { id: 'frost', name: 'Мороз', price: 62, drops: [{ k: 'heart', w: 1000 }, { k: 'bear', w: 1000 }, { k: 'gift', w: 1000 }, { k: 'rose', w: 1000 }, { k: 'cake', w: 1000 }, { k: 'snowglobe', w: 2000 }, { k: 'jellybunny', w: 1500 }, { k: 'candycane', w: 1500 }] },
  { id: 'star', name: 'Звёздный шанс', price: 95, drops: [{ stars: 1, w: 3190 }, { stars: 20, w: 3200 }, { stars: 50, w: 3600 }, { k: 'snowglobe', w: 10 }] },
  { id: 'arctic', name: 'Арктика', price: 105, drops: [{ k: 'snowglobe', w: 2800 }, { k: 'jellybunny', w: 2300 }, { k: 'candycane', w: 1800 }, { k: 'lolpop', w: 1500 }, { k: 'cookieheart', w: 1000 }, { k: 'evileye', w: 500 }, { k: 'magicpotion', w: 100 }] },
  { id: 'snow', name: 'Снег', price: 209, drops: [{ k: 'snowglobe', w: 2000 }, { k: 'jellybunny', w: 1800 }, { k: 'candycane', w: 1600 }, { k: 'lolpop', w: 1400 }, { k: 'cookieheart', w: 1300 }, { k: 'evileye', w: 1000 }, { k: 'lovecandle', w: 700 }, { k: 'crystalball', w: 200 }] },
  { id: 'santa', name: 'Санта', price: 219, drops: [{ k: 'gift', w: 1800 }, { k: 'bear', w: 1800 }, { k: 'rose', w: 1400 }, { k: 'cake', w: 1200 }, { k: 'snowglobe', w: 1500 }, { k: 'jellybunny', w: 1300 }, { k: 'candycane', w: 900 }, { k: 'toybear', w: 100 }] },
  { id: 'candy', name: 'Леденцы', price: 247, drops: [{ k: 'candycane', w: 2400 }, { k: 'lolpop', w: 2100 }, { k: 'cookieheart', w: 1900 }, { k: 'jellybunny', w: 1500 }, { k: 'snowglobe', w: 1000 }, { k: 'evileye', w: 700 }, { k: 'lovecandle', w: 300 }, { k: 'crystalball', w: 100 }] },
  { id: 'tree', name: 'Ёлка', price: 314, drops: [{ k: 'snowglobe', w: 2290 }, { k: 'candycane', w: 1800 }, { k: 'cookieheart', w: 1700 }, { k: 'toybear', w: 1400 }, { k: 'evileye', w: 1100 }, { k: 'lovecandle', w: 900 }, { k: 'crystalball', w: 500 }, { k: 'signetring', w: 300 }, { k: 'plushpepe', w: 10 }] },
  { id: 'queen', name: 'Снежная королева', price: 418, drops: [{ k: 'snowglobe', w: 1500 }, { k: 'jellybunny', w: 1400 }, { k: 'candycane', w: 1200 }, { k: 'lolpop', w: 1100 }, { k: 'cookieheart', w: 1000 }, { k: 'evileye', w: 900 }, { k: 'lovecandle', w: 800 }, { k: 'crystalball', w: 800 }, { k: 'toybear', w: 600 }, { k: 'diamondring', w: 500 }, { k: 'sharptongue', w: 200 }] },
  { id: 'ice', name: 'Ледяной импульс', price: 618, drops: [{ k: 'snowglobe', w: 2000 }, { k: 'jellybunny', w: 1700 }, { k: 'candycane', w: 1500 }, { k: 'lolpop', w: 1400 }, { k: 'cookieheart', w: 1200 }, { k: 'evileye', w: 900 }, { k: 'lovecandle', w: 600 }, { k: 'crystalball', w: 300 }, { k: 'toybear', w: 250 }, { k: 'signetring', w: 100 }, { k: 'diamondring', w: 40 }, { k: 'sharptongue', w: 10 }] },
  { id: 'sugar', name: 'Сахарная комната', price: 2375, drops: [{ k: 'evileye', w: 2500 }, { k: 'lovecandle', w: 2200 }, { k: 'crystalball', w: 1800 }, { k: 'toybear', w: 1300 }, { k: 'signetring', w: 900 }, { k: 'diamondring', w: 700 }, { k: 'sharptongue', w: 300 }, { k: 'vintagecigar', w: 200 }, { k: 'plushpepe', w: 100 }] },
  { id: 'vintage', name: 'Винтажный набор', price: 4750, drops: [{ k: 'toybear', w: 1600 }, { k: 'signetring', w: 1600 }, { k: 'diamondring', w: 1600 }, { k: 'sharptongue', w: 1200 }, { k: 'vintagecigar', w: 1200 }, { k: 'swisswatch', w: 1200 }, { k: 'perfumebottle', w: 1000 }, { k: 'nailbracelet', w: 400 }, { k: 'astralshard', w: 100 }, { k: 'durovscap', w: 100 }] },
  { id: 'clock', name: 'Механика времени', price: 6650, drops: [{ k: 'toybear', w: 1800 }, { k: 'diamondring', w: 1600 }, { k: 'signetring', w: 1600 }, { k: 'swisswatch', w: 1600 }, { k: 'vintagecigar', w: 1100 }, { k: 'perfumebottle', w: 1000 }, { k: 'nailbracelet', w: 700 }, { k: 'astralshard', w: 300 }, { k: 'durovscap', w: 300 }] },
  { id: 'crystal', name: 'Кристальный разлом', price: 11400, drops: [{ k: 'nailbracelet', w: 1700 }, { k: 'astralshard', w: 1700 }, { k: 'magicpotion', w: 1600 }, { k: 'heroichelmet', w: 1400 }, { k: 'scaredcat', w: 1200 }, { k: 'durovscap', w: 1000 }, { k: 'perfumebottle', w: 900 }, { k: 'plushpepe', w: 500 }] },
  { id: 'moon', name: 'Лунный архив', price: 14250, drops: [{ k: 'magicpotion', w: 2100 }, { k: 'astralshard', w: 1900 }, { k: 'nailbracelet', w: 1700 }, { k: 'heroichelmet', w: 1500 }, { k: 'scaredcat', w: 1000 }, { k: 'durovscap', w: 800 }, { k: 'perfumebottle', w: 500 }, { k: 'swisswatch', w: 300 }, { k: 'plushpepe', w: 200 }] },
  { id: 'night', name: 'Ночной экспресс', price: 33250, drops: [{ k: 'durovscap', w: 2200 }, { k: 'scaredcat', w: 1800 }, { k: 'heroichelmet', w: 1700 }, { k: 'astralshard', w: 1300 }, { k: 'nailbracelet', w: 1000 }, { k: 'magicpotion', w: 800 }, { k: 'perfumebottle', w: 600 }, { k: 'plushpepe', w: 600 }] },
  { id: 'cosmic', name: 'Космический сейф', price: 42750, drops: [{ k: 'durovscap', w: 2000 }, { k: 'scaredcat', w: 1800 }, { k: 'heroichelmet', w: 1600 }, { k: 'astralshard', w: 1500 }, { k: 'nailbracelet', w: 1100 }, { k: 'magicpotion', w: 900 }, { k: 'plushpepe', w: 500 }, { k: 'swisswatch', w: 600 }] },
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

  const m = CATALOG_MAP.get(d.k) || {
    slug: d.k,
    name: d.k,
    emoji: '🎁',
    price: 0
  };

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
  for (let i = 1; i <= k; i++) r = r * (n - k + i) / i;
  return Math.round(r);
}

function minesMultiplier(opened, mines) {
  if (opened <= 0) return 1;
  return Math.max(
    1,
    Math.floor((combo(25, opened) / combo(25 - mines, opened)) * 0.97 * 100) / 100
  );
}

app.get('/', (req, res) => res.json({ ok: true, service: 'JerUp' }));

app.get('/live', (req, res) => {
  res.json({ ok: true, events: liveEvents.slice(0, 40) });
});

app.get('/online', (req, res) => {
  const now = Date.now();

  for (const [k, t] of onlineMap.entries()) {
    if (now - t > 60000) onlineMap.delete(k);
  }

  res.json({ ok: true, count: onlineMap.size });
});

app.post('/me', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const user = await getOrCreateUser(auth.id);
    onlineMap.set(auth.id, Date.now());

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
    onlineMap.set(auth.id, Date.now());

    if (supabase) {
      await supabase
        .from('users')
        .update({ last_seen: new Date().toISOString() })
        .eq('id', auth.id);
    }

    const user = await getOrCreateUser(auth.id);

    res.json({
      ok: true,
      balance: user.balance,
      bal: user.balance
    });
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
      return res.status(500).json({
        ok: false,
        error: data?.description || 'invoice failed'
      });
    }

    res.json({
      ok: true,
      invoice_link: data.result,
      invoiceLink: data.result
    });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/withdraw', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const amount = Math.floor(Number(req.body.amount || 0));

    if (!amount || amount <= 0) {
      return res.status(400).json({ ok: false, error: 'bad amount' });
    }

    const user = await getOrCreateUser(auth.id);

    if (user.balance < amount) {
      return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });
    }

    const balance = await addBalance(auth.id, -amount);

    res.json({ ok: true, balance, bal: balance, amount });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

/* MINES — блок оставлен без изменений */
app.post('/mines/start', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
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
    res.json({ ok: true, gameId: id, bet, mines, opened: 0, multiplier: 1, balance });
  } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }); }
});

app.post('/mines/open', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const g = games.get(req.body.gameId);
    if (!g || !g.active || g.userId !== auth.id) return res.status(404).json({ ok: false, error: 'game not found' });
    const index = Math.floor(Number(req.body.index));
    if (index < 0 || index > 24 || g.openedSet.has(index)) return res.status(400).json({ ok: false, error: 'bad tile' });
    g.openedSet.add(index);
    const user = await getOrCreateUser(auth.id);
    if (g.positions.has(index)) { g.active = false; return res.json({ ok: true, bomb: true, gameOver: true, opened: g.opened, multiplier: 0, balance: user.balance }); }
    g.opened++;
    res.json({ ok: true, bomb: false, opened: g.opened, multiplier: minesMultiplier(g.opened, g.mines), balance: user.balance });
  } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }); }
});

app.post('/mines/cashout', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const g = games.get(req.body.gameId);
    if (!g || !g.active || g.userId !== auth.id) return res.status(404).json({ ok: false, error: 'game not found' });
    if (g.opened <= 0) return res.status(400).json({ ok: false, error: 'open a tile first' });
    const payout = Math.floor(g.bet * minesMultiplier(g.opened, g.mines));
    g.active = false;
    const balance = await addBalance(auth.id, payout);
    res.json({ ok: true, payout, multiplier: minesMultiplier(g.opened, g.mines), balance });
  } catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }); }
});

/* CASES */
app.post('/cases/open', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const def = CASES.find(c => c.id === (req.body.caseId || req.body.id));

    if (!def) {
      return res.status(400).json({ ok: false, error: 'case not found' });
    }

    const count = Math.min(10, Math.max(1, Math.floor(Number(req.body.count || 1))));
    const user = await getOrCreateUser(auth.id);

    if (user.balance < def.price * count) {
      return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });
    }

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
      pushLive(auth.name, 'Кейс', meta);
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

/* UPGRADE */
app.post('/upgrade/start', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const requestId = String(
      req.body.requestId
      || ('up_' + Date.now() + '_' + Math.random().toString(36).slice(2))
    );
    const requestKey = `${auth.id}:${requestId}`;

    if (settledUpgrades.has(requestKey)) {
      return res.json(settledUpgrades.get(requestKey));
    }

    const targetSlug = catalogSlug(req.body.targetSlug || req.body.target || '');
    const target = CATALOG_MAP.get(targetSlug);

    if (!target) {
      return res.status(400).json({ ok: false, error: 'target not found' });
    }

    let stakeValue = 0;
    let stakeSlug = catalogSlug(req.body.stakeSlug || req.body.stakeGiftSlug || '');
    const giftStake = req.body.stakeType === 'gift' || Boolean(stakeSlug);

    if (giftStake) {
      if (!stakeSlug) {
        return res.status(400).json({ ok: false, error: 'stake gift required' });
      }

      const stakeGift = CATALOG_MAP.get(stakeSlug);

      if (!stakeGift) {
        return res.status(400).json({ ok: false, error: 'stake gift not found' });
      }

      if (await getGiftCount(auth.id, stakeSlug) < 1) {
        return res.status(400).json({ ok: false, error: 'gift not in inventory' });
      }

      stakeValue = stakeGift.price;
    } else {
      stakeValue = Math.floor(Number(req.body.stakeAmount || req.body.bet || 0));

      if (!stakeValue || stakeValue <= 0) {
        return res.status(400).json({ ok: false, error: 'bad stake' });
      }

      const user = await getOrCreateUser(auth.id);

      if (user.balance < stakeValue) {
        return res.status(400).json({ ok: false, error: 'Недостаточно звёзд' });
      }
    }

    if (target.price <= stakeValue) {
      return res.status(400).json({ ok: false, error: 'target must be more expensive' });
    }

    if (target.price / stakeValue > 100) {
      return res.status(400).json({ ok: false, error: 'maximum multiplier is x100' });
    }

    // Сначала проверяем ставку и цель, затем списываем ставку.
    if (giftStake) {
      await addGift(auth.id, stakeSlug, -1);
    } else {
      await addBalance(auth.id, -stakeValue);
    }

    const chancePercent = stakeValue / target.price * 100;
    const bonusZoneWidth = Math.min(3, Math.max(0, 100 - chancePercent));
    const bonusRoll = Math.random() < 0.03;
    const BONUS_MULTS = [2, 4, 8, 16, 32, 64, 100];

    let win = false;
    let prize = null;
    let wheelRoll = 0;
    const bonusSteps = [];

    if (bonusRoll) {
      wheelRoll = chancePercent + Math.random() * bonusZoneWidth;

      let current = stakeValue;

      for (const multiplier of BONUS_MULTS) {
        const desired = current * multiplier;

        let candidates = UPGRADE_CATALOG
          .filter(item =>
            item.price > current
            && item.price >= desired * 0.85
            && item.price <= desired * 1.6
          )
          .sort((a, b) => Math.abs(a.price - desired) - Math.abs(b.price - desired));

        if (!candidates.length) {
          candidates = UPGRADE_CATALOG
            .filter(item => item.price > current)
            .sort((a, b) => a.price - b.price);
        }

        if (!candidates.length) break;

        const candidate = candidates[0];
        const stepChance = Math.min(100, current / candidate.price * 100);
        const stepWon = Math.random() < current / candidate.price;

        const step = {
          multiplier,
          slug: candidate.slug,
          name: candidate.name,
          price: candidate.price,
          emoji: candidate.emoji,
          image: giftImage(candidate.slug),
          chance: stepChance,
          won: stepWon
        };

        bonusSteps.push(step);

        if (!stepWon) break;

        current = candidate.price;
        prize = step;
      }

      win = bonusSteps.some(step => step.won);
    } else {
      win = Math.random() < stakeValue / target.price;

      if (win) {
        prize = {
          slug: target.slug,
          name: target.name,
          price: target.price,
          emoji: target.emoji,
          image: giftImage(target.slug)
        };

        wheelRoll = Math.random() * chancePercent;
      } else {
        const lossWidth = Math.max(0, 100 - chancePercent - bonusZoneWidth);
        wheelRoll = chancePercent + bonusZoneWidth + Math.random() * lossWidth;
      }
    }

    if (win && prize) {
      await addGift(auth.id, prize.slug, 1);
    } else {
      prize = null;
    }

    const balance = (await getOrCreateUser(auth.id)).balance;
    const targetInfo = {
      slug: target.slug,
      name: target.name,
      price: target.price,
      emoji: target.emoji,
      image: giftImage(target.slug)
    };

    const result = {
      ok: true,
      requestId,
      win,
      bonusTriggered: bonusRoll,
      bonusZone: { width: bonusZoneWidth },
      bonusSteps,
      bonusStreak: bonusSteps,
      chance: chancePercent,
      wheelRoll,
      prize,
      prizeSlug: prize?.slug || null,
      prizePrice: prize?.price || 0,
      target: targetInfo,
      stakeValue,
      balance,
      bal: balance
    };

    settledUpgrades.set(requestKey, result);

    if (win && prize) {
      pushLive(auth.name, 'Апгрейдер', prize);
    }

    res.json(result);
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.post('/upgrade/finish', (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const requestKey = `${auth.id}:${String(req.body.requestId || '')}`;
    const result = settledUpgrades.get(requestKey);

    if (!result) {
      return res.status(404).json({ ok: false, error: 'not found' });
    }

    res.json(result);
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

/* INVENTORY */
app.post('/inventory', async (req, res) => {
  try {
    const auth = authFromBody(req.body);
    const rows = await getInventoryRows(auth.id);
    const items = [];

    // Отдаём по одной записи на подарок, чтобы фронтенд мог
    // выбирать и продавать по одному экземпляру.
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
          gift_slug: slug,
          name: meta.name,
          gift_name: meta.name,
          emoji: meta.emoji,
          image: giftImage(slug),
          price: meta.price,
          sellPrice: meta.price,
          count: 1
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
    const slug = catalogSlug(
      req.body.slug || req.body.itemSlug || req.body.giftSlug || ''
    );
    const meta = CATALOG_MAP.get(slug);

    if (!meta) {
      return res.status(400).json({ ok: false, error: 'item not found' });
    }

    if (await getGiftCount(auth.id, slug) < 1) {
      return res.status(400).json({ ok: false, error: 'item not in inventory' });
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
        inline_keyboard: [[
          { text: '🚀 Открыть JerUp', web_app: { url: WEB_APP_URL } }
        ]]
      }
    });
  }
});

app.listen(PORT, () => console.log('JerUp server on', PORT));
