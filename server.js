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
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID || '9071273799';
const PORT = process.env.PORT || 3000;
const WEBHOOK_URL = process.env.WEBHOOK_URL || 'https://jerup-server.onrender.com';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!BOT_TOKEN) throw new Error('Не задана переменная окружения BOT_TOKEN');
if (!SUPABASE_URL) throw new Error('Не задана переменная окружения SUPABASE_URL');
if (!SUPABASE_KEY) throw new Error('Не задана переменная окружения SUPABASE_KEY');

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const bot = new TelegramBot(BOT_TOKEN, { polling: false });

const onlineMap = Object.create(null);
const games = Object.create(null);
const processedCharges = new Set();
const processingCharges = new Set();
const settledUpgrades = new Map();
const upgradeRequestResults = new Map();

/* ---------- initData ---------- */

function verifyInitData(initData) {
  if (typeof initData !== 'string' || !initData) return false;

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');

    if (!hash) return false;

    params.delete('hash');

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');

    const secret = crypto
      .createHmac('sha256', 'WebAppData')
      .update(BOT_TOKEN)
      .digest();

    const expectedHash = crypto
      .createHmac('sha256', secret)
      .update(dataCheckString)
      .digest();

    const receivedHash = Buffer.from(hash, 'hex');

    if (receivedHash.length !== expectedHash.length) return false;

    return crypto.timingSafeEqual(expectedHash, receivedHash);
  } catch {
    return false;
  }
}

function getUserFromInitData(initData) {
  try {
    const params = new URLSearchParams(initData);
    const userData = params.get('user');

    if (!userData) return null;

    return JSON.parse(userData);
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const initData = req.body && req.body.initData;

  if (!initData || !verifyInitData(initData)) {
    return res.status(403).json({ error: 'Invalid initData' });
  }

  const user = getUserFromInitData(initData);

  if (!user || !user.id) {
    return res.status(403).json({ error: 'Invalid Telegram user' });
  }

  req.tgUser = user;
  next();
}

async function ensureUser(telegramUser) {
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('id', telegramUser.id)
    .maybeSingle();

  if (error) throw error;

  if (!data) {
    const newUser = {
      id: telegramUser.id,
      bal: 0,
      username: telegramUser.username || '',
      first_name: telegramUser.first_name || 'Игрок',
      photo_url: telegramUser.photo_url || ''
    };

    const { data: createdUser, error: insertError } = await supabase
      .from('users')
      .insert(newUser)
      .select('*')
      .single();

    if (!insertError && createdUser) return createdUser;

    // Если запись создалась параллельно другим запросом — читаем её.
    const { data: existingUser, error: readError } = await supabase
      .from('users')
      .select('*')
      .eq('id', telegramUser.id)
      .maybeSingle();

    if (!readError && existingUser) return existingUser;

    throw insertError || readError || new Error('Не удалось создать пользователя');
  }

  const profileUpdate = {
    username: telegramUser.username || data.username || '',
    first_name: telegramUser.first_name || data.first_name || 'Игрок',
    photo_url: telegramUser.photo_url || data.photo_url || ''
  };

  const { error: updateError } = await supabase
    .from('users')
    .update(profileUpdate)
    .eq('id', telegramUser.id);

  if (updateError) throw updateError;

  return { ...data, ...profileUpdate };
}

function calcMult(n, m) {
  let value = 1;

  for (let k = 0; k < n; k++) {
    value *= (25 - k) / (25 - m - k);
  }

  return n ? Math.floor(value * 97) / 100 : 1;
}

/* ---------- ДАННЫЕ ДЛЯ КЕЙСОВ И АПГРЕЙДА ---------- */

const GIFT_PRICES = {
  heart: 15,
  bear: 15,
  gift: 25,
  rose: 25,
  cake: 50,
  bouquet: 50,
  rocket: 50,
  champagne: 50,
  trophy: 100,
  ring: 100,
  diamond: 100,

  lolpop: 540,
  candycane: 500,
  snowglobe: 370,
  cookieheart: 630,
  jellybunny: 480,
  toybear: 3370,
  evileye: 900,
  sharptongue: 4500,
  diamondring: 3600,
  lovecandle: 1100,
  crystalball: 1300,
  signetring: 3500,
  swisswatch: 4700,
  vintagecigar: 4500,
  scaredcat: 24000,
  magicpotion: 13480,
  heroichelmet: 17600,
  astralshard: 12500,
  nailbracelet: 12000,
  durovscap: 38000,
  perfumebottle: 7200,
  plushpepe: 350000,

  bowtie: 150,
  hypnolollipop: 200,
  easteregg: 250,
  gingercookie: 400,
  santahat: 600,
  partysparkler: 850,
  eternalrose: 2500,
  genielamp: 10000,
  lowrider: 20000,
  jollychimp: 35000,
  iongem: 75000,
  preciouspeach: 150000,
  heartlocket: 350000,

  'standard-heart': 15,
  'standard-bear': 15,
  'standard-gift': 25,
  'standard-rose': 25,
  'standard-cake': 50,
  'standard-bouquet': 50,
  'standard-rocket': 50,
  'standard-champagne': 50,
  'standard-trophy': 100,
  'standard-ring': 100,
  'standard-diamond': 100
};

const STAR_REWARDS = {
  star_1: 1,
  star_20: 20,
  star_50: 50
};

const CASE_DATA = {
  pocket: {
    cost: 24,
    prizes: [
      { id: 'heart', c: 25 },
      { id: 'bear', c: 25 },
      { id: 'gift', c: 25 },
      { id: 'rose', c: 24.9 },
      { id: 'snowglobe', c: 0.1 }
    ]
  },
  mix: {
    cost: 48,
    prizes: [
      { id: 'rose', c: 20 },
      { id: 'cake', c: 20 },
      { id: 'bouquet', c: 20 },
      { id: 'rocket', c: 20 },
      { id: 'champagne', c: 19.9 },
      { id: 'jellybunny', c: 0.1 }
    ]
  },
  frost: {
    cost: 62,
    prizes: [
      { id: 'heart', c: 10 },
      { id: 'bear', c: 10 },
      { id: 'gift', c: 10 },
      { id: 'rose', c: 10 },
      { id: 'cake', c: 10 },
      { id: 'snowglobe', c: 20 },
      { id: 'jellybunny', c: 15 },
      { id: 'candycane', c: 15 }
    ]
  },
  star: {
    cost: 95,
    prizes: [
      { id: 'star_1', c: 31.9 },
      { id: 'star_20', c: 32 },
      { id: 'star_50', c: 36 },
      { id: 'snowglobe', c: 0.1 }
    ]
  },
  arctic: {
    cost: 105,
    prizes: [
      { id: 'snowglobe', c: 28 },
      { id: 'jellybunny', c: 23 },
      { id: 'candycane', c: 18 },
      { id: 'lolpop', c: 15 },
      { id: 'cookieheart', c: 10 },
      { id: 'evileye', c: 5 },
      { id: 'magicpotion', c: 1 }
    ]
  },
  snow: {
    cost: 209,
    prizes: [
      { id: 'snowglobe', c: 20 },
      { id: 'jellybunny', c: 18 },
      { id: 'candycane', c: 16 },
      { id: 'lolpop', c: 14 },
      { id: 'cookieheart', c: 13 },
      { id: 'evileye', c: 10 },
      { id: 'lovecandle', c: 7 },
      { id: 'crystalball', c: 2 }
    ]
  },
  santa: {
    cost: 219,
    prizes: [
      { id: 'gift', c: 18 },
      { id: 'bear', c: 18 },
      { id: 'rose', c: 14 },
      { id: 'cake', c: 12 },
      { id: 'snowglobe', c: 15 },
      { id: 'jellybunny', c: 13 },
      { id: 'candycane', c: 9 },
      { id: 'toybear', c: 1 }
    ]
  },
  candy: {
    cost: 247,
    prizes: [
      { id: 'candycane', c: 24 },
      { id: 'lolpop', c: 21 },
      { id: 'cookieheart', c: 19 },
      { id: 'jellybunny', c: 15 },
      { id: 'snowglobe', c: 10 },
      { id: 'evileye', c: 7 },
      { id: 'lovecandle', c: 3 },
      { id: 'crystalball', c: 1 }
    ]
  },
  tree: {
    cost: 314,
    prizes: [
      { id: 'snowglobe', c: 22.9 },
      { id: 'candycane', c: 18 },
      { id: 'cookieheart', c: 17 },
      { id: 'toybear', c: 14 },
      { id: 'evileye', c: 11 },
      { id: 'lovecandle', c: 9 },
      { id: 'crystalball', c: 5 },
      { id: 'signetring', c: 3 },
      { id: 'plushpepe', c: 0.1 }
    ]
  },
  queen: {
    cost: 418,
    prizes: [
      { id: 'snowglobe', c: 15 },
      { id: 'jellybunny', c: 14 },
      { id: 'candycane', c: 12 },
      { id: 'lolpop', c: 11 },
      { id: 'cookieheart', c: 10 },
      { id: 'evileye', c: 9 },
      { id: 'lovecandle', c: 8 },
      { id: 'crystalball', c: 8 },
      { id: 'toybear', c: 6 },
      { id: 'diamondring', c: 5 },
      { id: 'sharptongue', c: 2 }
    ]
  },
  ice: {
    cost: 618,
    prizes: [
      { id: 'snowglobe', c: 20 },
      { id: 'jellybunny', c: 17 },
      { id: 'candycane', c: 15 },
      { id: 'lolpop', c: 14 },
      { id: 'cookieheart', c: 12 },
      { id: 'evileye', c: 9 },
      { id: 'lovecandle', c: 6 },
      { id: 'crystalball', c: 3 },
      { id: 'toybear', c: 2.5 },
      { id: 'signetring', c: 1 },
      { id: 'diamondring', c: 0.4 },
      { id: 'sharptongue', c: 0.1 }
    ]
  },
  sugar: {
    cost: 2375,
    prizes: [
      { id: 'evileye', c: 25 },
      { id: 'lovecandle', c: 22 },
      { id: 'crystalball', c: 18 },
      { id: 'toybear', c: 13 },
      { id: 'signetring', c: 9 },
      { id: 'diamondring', c: 7 },
      { id: 'sharptongue', c: 3 },
      { id: 'vintagecigar', c: 2 },
      { id: 'plushpepe', c: 1 }
    ]
  },
  vintage: {
    cost: 4750,
    prizes: [
      { id: 'toybear', c: 16 },
      { id: 'signetring', c: 16 },
      { id: 'diamondring', c: 16 },
      { id: 'sharptongue', c: 12 },
      { id: 'vintagecigar', c: 12 },
      { id: 'swisswatch', c: 12 },
      { id: 'perfumebottle', c: 10 },
      { id: 'nailbracelet', c: 4 },
      { id: 'astralshard', c: 1 },
      { id: 'durovscap', c: 1 }
    ]
  },
  clock: {
    cost: 6650,
    prizes: [
      { id: 'toybear', c: 18 },
      { id: 'diamondring', c: 16 },
      { id: 'signetring', c: 16 },
      { id: 'swisswatch', c: 16 },
      { id: 'vintagecigar', c: 11 },
      { id: 'perfumebottle', c: 10 },
      { id: 'nailbracelet', c: 7 },
      { id: 'astralshard', c: 3 },
      { id: 'durovscap', c: 3 }
    ]
  },
  crystal: {
    cost: 11400,
    prizes: [
      { id: 'nailbracelet', c: 17 },
      { id: 'astralshard', c: 17 },
      { id: 'magicpotion', c: 16 },
      { id: 'heroichelmet', c: 14 },
      { id: 'scaredcat', c: 12 },
      { id: 'durovscap', c: 10 },
      { id: 'perfumebottle', c: 9 },
      { id: 'plushpepe', c: 5 }
    ]
  },
  moon: {
    cost: 14250,
    prizes: [
      { id: 'magicpotion', c: 21 },
      { id: 'astralshard', c: 19 },
      { id: 'nailbracelet', c: 17 },
      { id: 'heroichelmet', c: 15 },
      { id: 'scaredcat', c: 10 },
      { id: 'durovscap', c: 8 },
      { id: 'perfumebottle', c: 5 },
      { id: 'swisswatch', c: 3 },
      { id: 'plushpepe', c: 2 }
    ]
  },
  night: {
    cost: 33250,
    prizes: [
      { id: 'durovscap', c: 22 },
      { id: 'scaredcat', c: 18 },
      { id: 'heroichelmet', c: 17 },
      { id: 'astralshard', c: 13 },
      { id: 'nailbracelet', c: 10 },
      { id: 'magicpotion', c: 8 },
      { id: 'perfumebottle', c: 6 },
      { id: 'plushpepe', c: 6 }
    ]
  },
  cosmic: {
    cost: 42750,
    prizes: [
      { id: 'durovscap', c: 20 },
      { id: 'scaredcat', c: 18 },
      { id: 'heroichelmet', c: 16 },
      { id: 'astralshard', c: 15 },
      { id: 'nailbracelet', c: 11 },
      { id: 'magicpotion', c: 9 },
      { id: 'plushpepe', c: 5 },
      { id: 'swisswatch', c: 6 }
    ]
  },
  pepe: {
    cost: 95000,
    prizes: [
      { id: 'plushpepe', c: 15 },
      { id: 'durovscap', c: 18 },
      { id: 'scaredcat', c: 18 },
      { id: 'heroichelmet', c: 15 },
      { id: 'astralshard', c: 13 },
      { id: 'magicpotion', c: 9 },
      { id: 'nailbracelet', c: 7 },
      { id: 'swisswatch', c: 5 }
    ]
  }
};

/* ---------- Апгрейдер: серверный результат и x2-стрик ---------- */

const UPGRADE_BONUS_ZONE_PERCENT = 2;
const UPGRADE_STREAK_MULTIPLIERS = [2, 4, 8, 16, 32, 64, 100];

function normalizeUpgradeSlug(value) {
  let slug = String(value || '').trim().toLowerCase();

  if (slug.startsWith('standard-')) {
    slug = slug.slice('standard-'.length);
  }

  return slug;
}

function simulateUpgradeStreak(bet) {
  const gifts = Object.entries(GIFT_PRICES)
    .filter(([slug, price]) => {
      return (
        !slug.startsWith('standard-') &&
        Number.isFinite(Number(price)) &&
        Number(price) > bet &&
        Number(price) <= bet * 100
      );
    })
    .map(([slug, price]) => ({
      slug,
      price: Number(price)
    }))
    .sort((a, b) => a.price - b.price);

  const steps = [];
  let previousPrice = bet;

  for (const requestedMultiplier of UPGRADE_STREAK_MULTIPLIERS) {
    const candidates = gifts.filter(item => item.price > previousPrice);

    if (!candidates.length) break;

    const requestedPrice = bet * requestedMultiplier;
    let selected = candidates[0];

    for (const candidate of candidates) {
      if (
        Math.abs(candidate.price - requestedPrice) <
        Math.abs(selected.price - requestedPrice)
      ) {
        selected = candidate;
      }
    }

    const chance = Math.min(100, (bet / selected.price) * 100);
    const roll = crypto.randomInt(1000000) / 10000;
    const won = roll < chance;

    steps.push({
      slug: selected.slug,
      price: selected.price,
      multiplier: Number((selected.price / bet).toFixed(2)),
      chance: Number(chance.toFixed(4)),
      won
    });

    if (won) {
      return {
        won: true,
        prizeSlug: selected.slug,
        prizePrice: selected.price,
        steps
      };
    }

    previousPrice = selected.price;
  }

  return {
    won: false,
    prizeSlug: null,
    prizePrice: 0,
    steps
  };
}

function getWheelGeometry(roll, chance, bonusWidth) {
  const chanceDegrees = chance * 3.6;
  const bonusDegrees = bonusWidth * 3.6;
  const bonusStart = (180 - bonusDegrees / 2 + 360) % 360;
  const greenStart = (bonusStart - chanceDegrees + 720) % 360;
  const lossStart = (bonusStart + bonusDegrees) % 360;
  const lossDegrees = Math.max(0, 360 - chanceDegrees - bonusDegrees);

  let stopAngle;

  if (roll < chance && chance > 0) {
    stopAngle =
      (greenStart + (roll / chance) * chanceDegrees + 360) % 360;
  } else if (roll < chance + bonusWidth && bonusWidth > 0) {
    stopAngle =
      (bonusStart + ((roll - chance) / bonusWidth) * bonusDegrees + 360) % 360;
  } else if (lossDegrees > 0) {
    const lossRange = Math.max(0.000001, 100 - chance - bonusWidth);
    const lossProgress = Math.min(
      1,
      Math.max(0, (roll - chance - bonusWidth) / lossRange)
    );

    stopAngle = (lossStart + lossProgress * lossDegrees + 360) % 360;
  } else {
    stopAngle = 180;
  }

  return {
    greenStart,
    greenDegrees: chanceDegrees,
    bonusStart,
    bonusDegrees,
    lossStart,
    lossDegrees,
    stopAngle
  };
}

app.post('/upgrade/start', auth, async (req, res) => {
  let removedStakeItem = null;
  let deductedStars = false;
  let newBalance = 0;

  try {
    const user = await ensureUser(req.tgUser);
    const currentBalance = Number(user.bal) || 0;

    const stakeItemId =
      req.body.stakeItemId ||
      req.body.inventoryItemId ||
      null;

    let bet = Math.floor(Number(req.body.bet));
    let stakeItem = null;

    if (stakeItemId) {
      const { data, error } = await supabase
        .from('inventory')
        .select('*')
        .eq('user_id', user.id)
        .eq('id', stakeItemId)
        .maybeSingle();

      if (error) {
        console.error('Upgrade inventory lookup error:', error);
        return res.status(500).json({ error: 'Не удалось проверить подарок' });
      }

      if (!data) {
        return res.json({ error: 'Подарок не найден в инвентаре' });
      }

      stakeItem = data;
      bet = Math.floor(Number(data.price));
    }

    if (!Number.isSafeInteger(bet) || bet < 1) {
      return res.json({ error: 'Минимум 1★' });
    }

    const requestedSlug =
      req.body.targetSlug ||
      req.body.prizeSlug ||
      '';

    let targetSlug = normalizeUpgradeSlug(requestedSlug);

    const hasTargetPrice = req.body.targetPrice != null;
    const requestedTargetPrice = hasTargetPrice
      ? Number(req.body.targetPrice)
      : null;

    if (
      hasTargetPrice &&
      (!Number.isSafeInteger(Math.floor(requestedTargetPrice)) ||
        requestedTargetPrice <= 0)
    ) {
      return res.json({ error: 'Некорректная цена подарка' });
    }

    if (!targetSlug && Number.isFinite(requestedTargetPrice)) {
      targetSlug = Object.keys(GIFT_PRICES).find(slug => {
        return (
          !slug.startsWith('standard-') &&
          Number(GIFT_PRICES[slug]) === Math.floor(requestedTargetPrice)
        );
      });
    }

    if (
      !targetSlug ||
      !Object.prototype.hasOwnProperty.call(GIFT_PRICES, targetSlug)
    ) {
      return res.json({ error: 'Неизвестный подарок для апгрейда' });
    }

    const targetPrice = Number(GIFT_PRICES[targetSlug]);

    if (
      hasTargetPrice &&
      Math.floor(requestedTargetPrice) !== targetPrice
    ) {
      return res.json({ error: 'Цена подарка не совпадает с каталогом' });
    }

    if (targetPrice <= bet) {
      return res.json({ error: 'Подарок должен быть дороже ставки' });
    }

    if (targetPrice > bet * 100) {
      return res.json({ error: 'Максимальный множитель — ×100' });
    }

    if (!stakeItem && currentBalance < bet) {
      return res.json({ error: 'Недостаточно звёзд' });
    }

    const chance = Math.min(100, (bet / targetPrice) * 100);
    const multiplier = targetPrice / bet;
    const wheelRoll = crypto.randomInt(1000000) / 10000;

    const bonusWidth = Math.min(
      UPGRADE_BONUS_ZONE_PERCENT,
      Math.max(0, 100 - chance)
    );

    let won = false;
    let bonusTriggered = false;
    let outcome = 'lose';
    let prizeSlug = null;
    let prizePrice = 0;
    let bonusSteps = [];

    if (wheelRoll < chance) {
      won = true;
      outcome = 'win';
      prizeSlug = targetSlug;
      prizePrice = targetPrice;
    } else if (wheelRoll < chance + bonusWidth) {
      bonusTriggered = true;

      const streak = simulateUpgradeStreak(bet);
      bonusSteps = streak.steps;
      won = streak.won;

      if (streak.won) {
        outcome = 'bonus_win';
        prizeSlug = streak.prizeSlug;
        prizePrice = streak.prizePrice;
      } else {
        outcome = 'bonus_loss';
      }
    }

    newBalance = currentBalance;

    if (stakeItem) {
      const { data: removed, error: removeError } = await supabase
        .from('inventory')
        .delete()
        .eq('user_id', user.id)
        .eq('id', stakeItemId)
        .select('id')
        .maybeSingle();

      if (removeError || !removed) {
        if (removeError) console.error('Upgrade stake removal error:', removeError);
        return res.json({
          error: 'Не удалось использовать подарок из инвентаря'
        });
      }

      removedStakeItem = stakeItem;
    } else {
      const { data: updatedUser, error: balanceError } = await supabase
        .from('users')
        .update({ bal: currentBalance - bet })
        .eq('id', user.id)
        .select('bal')
        .single();

      if (balanceError || !updatedUser) {
        if (balanceError) console.error('Upgrade balance update error:', balanceError);
        return res.status(500).json({
          error: 'Не удалось сохранить баланс'
        });
      }

      deductedStars = true;
      newBalance = Number(updatedUser.bal) || 0;
    }

    if (won && prizeSlug) {
      const { error: prizeError } = await supabase
        .from('inventory')
        .insert({
          user_id: user.id,
          gift_slug: prizeSlug,
          gift_name: prizeSlug,
          price: prizePrice
        });

      if (prizeError) {
        console.error('Upgrade prize insert error:', prizeError);

        // Возвращаем ставку, если выигранный подарок не удалось сохранить.
        if (removedStakeItem) {
          await supabase.from('inventory').insert({
            user_id: user.id,
            gift_slug: removedStakeItem.gift_slug,
            gift_name: removedStakeItem.gift_name,
            price: removedStakeItem.price
          });
        } else if (deductedStars) {
          await supabase
            .from('users')
            .update({ bal: newBalance + bet })
            .eq('id', user.id);
        }

        return res.status(500).json({
          error: 'Не удалось сохранить выигрыш'
        });
      }
    }

    const gameId = crypto.randomUUID();

    const result = {
      ok: true,
      gameId,
      bal: newBalance,
      win: won,
      prize: prizeSlug,
      prizeSlug,
      prizePrice,
      chance,
      mult: multiplier,
      outcome,
      bonusTriggered,
      bonusSteps,
      wheelRoll,
      bonusZone: {
        start: chance,
        end: chance + bonusWidth,
        width: bonusWidth
      },
      wheel: getWheelGeometry(wheelRoll, chance, bonusWidth)
    };

    const expiresAt = Date.now() + 30 * 60 * 1000;

    settledUpgrades.set(gameId, {
      userId: String(user.id),
      result,
      expiresAt
    });

    const requestId = String(req.body.requestId || '').trim().slice(0, 100);

    if (requestId) {
      const requestKey = `${user.id}:${requestId}`;
      upgradeRequestResults.set(requestKey, {
        result,
        expiresAt
      });
    }

    // Удаляем устаревшие результаты.
    const now = Date.now();

    for (const [id, entry] of settledUpgrades) {
      if (entry.expiresAt < now) settledUpgrades.delete(id);
    }

    for (const [id, entry] of upgradeRequestResults) {
      if (entry.expiresAt < now) upgradeRequestResults.delete(id);
    }

    res.json(result);
  } catch (error) {
    console.error('Upgrade start error:', error);
    res.status(500).json({ error: 'Ошибка апгрейдера' });
  }
});

app.post('/upgrade/finish', auth, async (req, res) => {
  const requestId = String(req.body.requestId || '').trim().slice(0, 100);
  const gameId = String(req.body.gameId || '');
  const now = Date.now();

  for (const [id, entry] of settledUpgrades) {
    if (entry.expiresAt < now) settledUpgrades.delete(id);
  }

  for (const [id, entry] of upgradeRequestResults) {
    if (entry.expiresAt < now) upgradeRequestResults.delete(id);
  }

  if (requestId) {
    const requestKey = `${req.tgUser.id}:${requestId}`;
    const cached = upgradeRequestResults.get(requestKey);

    if (cached) return res.json(cached.result);
  }

  const entry = settledUpgrades.get(gameId);

  if (!entry || entry.userId !== String(req.tgUser.id)) {
    return res.status(404).json({
      error: 'Раунд не найден или уже устарел'
    });
  }

  // Результат уже рассчитан сервером в /upgrade/start.
  // Клиент не может подменить win или prizeSlug.
  res.json(entry.result);
});

/* ---------- /me ---------- */

app.post('/me', auth, async (req, res) => {
  try {
    const user = await ensureUser(req.tgUser);

    res.json({
      bal: Number(user.bal) || 0,
      username: user.username || '',
      firstName: user.first_name || 'Игрок',
      photoUrl: user.photo_url || ''
    });
  } catch (error) {
    console.error('/me error:', error);
    res.status(500).json({ error: 'Не удалось загрузить профиль' });
  }
});

/* ---------- /heartbeat и /online ---------- */

app.post('/heartbeat', auth, (req, res) => {
  onlineMap[String(req.tgUser.id)] = Date.now();
  res.json({ ok: true });
});

app.get('/online', (req, res) => {
  const now = Date.now();

  for (const id of Object.keys(onlineMap)) {
    if (now - onlineMap[id] > 60000) delete onlineMap[id];
  }

  // Этот endpoint возвращает только число игроков онлайн.
  res.json({ count: Object.keys(onlineMap).length });
});

/* ---------- /create-invoice ---------- */

app.post('/create-invoice', auth, async (req, res) => {
  const amount = Math.floor(Number(req.body.amount));

  if (!Number.isSafeInteger(amount) || amount < 10) {
    return res.json({ error: 'Минимум 10★' });
  }

  try {
    const user = await ensureUser(req.tgUser);
    const payload = `deposit:${user.id}:${amount}:${Date.now()}`;

    const invoiceLink = await bot.createInvoiceLink(
      'Пополнение JerUp',
      `Пополнение на ${amount}★ + бонус 5%`,
      payload,
      '',
      'XTR',
      [{ label: `${amount}★`, amount }]
    );

    res.json({ invoiceLink });
  } catch (error) {
    console.error('Create invoice error:', error);
    res.json({ error: 'Ошибка создания счёта' });
  }
});

/* ---------- Webhook ---------- */

app.post('/webhook/:token', (req, res) => {
  if (req.params.token !== BOT_TOKEN) return res.sendStatus(403);

  bot.processUpdate(req.body);
  res.sendStatus(200);
});

bot.on('pre_checkout_query', query => {
  bot.answerPreCheckoutQuery(query.id, true).catch(() => {});
});

bot.on('successful_payment', async msg => {
  const chargeId = msg.successful_payment.telegram_payment_charge_id;

  if (
    !chargeId ||
    processedCharges.has(chargeId) ||
    processingCharges.has(chargeId)
  ) {
    return;
  }

  processingCharges.add(chargeId);

  try {
    const userId = msg.from.id;
    const amount = Number(msg.successful_payment.total_amount);

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      console.error('Invalid successful payment amount');
      return;
    }

    const bonus = Math.floor(amount * 0.05);
    const total = amount + bonus;

    const { data, error } = await supabase
      .from('users')
      .select('bal')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      console.error('Payment user lookup error:', error);
      return;
    }

    if (!data) {
      const { error: insertError } = await supabase
        .from('users')
        .insert({
          id: userId,
          bal: total,
          username: msg.from.username || '',
          first_name: msg.from.first_name || 'Игрок',
          photo_url: ''
        });

      if (insertError) {
        console.error('Payment user insert error:', insertError);
        return;
      }
    } else {
      const currentBalance = Number(data.bal) || 0;

      const { error: updateError } = await supabase
        .from('users')
        .update({ bal: currentBalance + total })
        .eq('id', userId);

      if (updateError) {
        console.error('Payment balance update error:', updateError);
        return;
      }
    }

    processedCharges.add(chargeId);

    bot.sendMessage(
      OWNER_CHAT_ID,
      `💰 Пополнение\nID: ${userId}\nСумма: ${amount}★ + бонус ${bonus}★`
    ).catch(() => {});

    bot.sendMessage(
      userId,
      `✅ Пополнено на ${amount}★ + бонус ${bonus}★`
    ).catch(() => {});
  } catch (error) {
    console.error('Successful payment handler error:', error);
  } finally {
    processingCharges.delete(chargeId);
  }
});

/* ---------- /withdraw ---------- */

app.post('/withdraw', auth, async (req, res) => {
  try {
    const amount = Math.floor(Number(req.body.amount));
    const user = await ensureUser(req.tgUser);
    const currentBalance = Number(user.bal) || 0;

    if (!Number.isSafeInteger(amount) || amount < 15) {
      return res.json({ error: 'Минимум 15★' });
    }

    if (currentBalance < amount) {
      return res.json({ error: 'Недостаточно звёзд' });
    }

    const newBalance = currentBalance - amount;

    const { error } = await supabase
      .from('users')
      .update({ bal: newBalance })
      .eq('id', user.id);

    if (error) {
      console.error('Withdraw balance update error:', error);
      return res.status(500).json({ error: 'Не удалось сохранить баланс' });
    }

    await bot.sendMessage(
      OWNER_CHAT_ID,
      `💸 Заявка на вывод\nПользователь: @${user.username || user.id}\nСумма: ${amount}★\nОтправь подарок/деньги вручную.`
    ).catch(() => {});

    res.json({ ok: true, bal: newBalance });
  } catch (error) {
    console.error('Withdraw error:', error);
    res.status(500).json({ error: 'Ошибка вывода' });
  }
});

/* ---------- МИНЫ ---------- */
/* Механику и API мин оставил без изменений. */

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
  try {
    const user = await ensureUser(req.tgUser);
    const caseId = String(req.body.caseId || '');
    const currentBalance = Number(user.bal) || 0;
    const caseData = CASE_DATA[caseId];

    if (!caseData) return res.json({ error: 'Кейс не найден' });
    if (currentBalance < caseData.cost) {
      return res.json({ error: 'Недостаточно звёзд' });
    }

    const roll = Math.random() * 100;
    let accumulated = 0;
    let prize = caseData.prizes[caseData.prizes.length - 1];

    for (const item of caseData.prizes) {
      accumulated += item.c;

      if (roll < accumulated) {
        prize = item;
        break;
      }
    }

    let newBalance = currentBalance - caseData.cost;

    if (STAR_REWARDS[prize.id]) {
      newBalance += STAR_REWARDS[prize.id];
    } else {
      const { error: inventoryError } = await supabase
        .from('inventory')
        .insert({
          user_id: user.id,
          gift_slug: prize.id,
          gift_name: prize.id,
          price: GIFT_PRICES[prize.id] || 0
        });

      if (inventoryError) {
        console.error('Case inventory insert error:', inventoryError);
        return res.status(500).json({ error: 'Не удалось сохранить подарок' });
      }
    }

    const { error: balanceError } = await supabase
      .from('users')
      .update({ bal: newBalance })
      .eq('id', user.id);

    if (balanceError) {
      console.error('Case balance update error:', balanceError);
      return res.status(500).json({ error: 'Не удалось сохранить баланс' });
    }

    res.json({
      ok: true,
      bal: newBalance,
      prize: prize.id
    });
  } catch (error) {
    console.error('Case open error:', error);
    res.status(500).json({ error: 'Ошибка открытия кейса' });
  }
});

/* ---------- ИНВЕНТАРЬ ---------- */

app.post('/inventory', auth, async (req, res) => {
  try {
    const user = await ensureUser(req.tgUser);

    const { data, error } = await supabase
      .from('inventory')
      .select('*')
      .eq('user_id', user.id)
      .order('id', { ascending: false });

    if (error) {
      console.error('Inventory load error:', error);
      return res.status(500).json({ error: 'Не удалось загрузить инвентарь' });
    }

    res.json({ items: data || [] });
  } catch (error) {
    console.error('Inventory error:', error);
    res.status(500).json({ error: 'Ошибка загрузки инвентаря' });
  }
});

app.post('/inventory/sell', auth, async (req, res) => {
  try {
    const user = await ensureUser(req.tgUser);
    const itemId = req.body.itemId;

    if (itemId == null) return res.json({ error: 'Не указан подарок' });

    const { data: item, error: lookupError } = await supabase
      .from('inventory')
      .select('*')
      .eq('user_id', user.id)
      .eq('id', itemId)
      .maybeSingle();

    if (lookupError) {
      console.error('Inventory item lookup error:', lookupError);
      return res.status(500).json({ error: 'Не удалось проверить подарок' });
    }

    if (!item) return res.json({ error: 'Не найдено' });

    const { data: deletedItem, error: deleteError } = await supabase
      .from('inventory')
      .delete()
      .eq('user_id', user.id)
      .eq('id', itemId)
      .select('id')
      .maybeSingle();

    if (deleteError || !deletedItem) {
      if (deleteError) console.error('Inventory delete error:', deleteError);
      return res.status(500).json({ error: 'Не удалось продать подарок' });
    }

    const newBalance = (Number(user.bal) || 0) + (Number(item.price) || 0);

    const { error: balanceError } = await supabase
      .from('users')
      .update({ bal: newBalance })
      .eq('id', user.id);

    if (balanceError) {
      console.error('Inventory sale balance error:', balanceError);
      return res.status(500).json({ error: 'Не удалось обновить баланс' });
    }

    res.json({ ok: true, bal: newBalance });
  } catch (error) {
    console.error('Inventory sell error:', error);
    res.status(500).json({ error: 'Ошибка продажи подарка' });
  }
});

/* ---------- /start ---------- */

bot.onText(/\/start/, msg => {
  const chatId = msg.chat.id;
  const photoUrl =
    'https://raw.githubusercontent.com/nezerovgga-commits/jerup/main/file_00000000aabc81f488bdd81c888eb18a.png';

  bot.sendPhoto(chatId, photoUrl, {
    caption: 'Добро пожаловать в JerUp! Нажми «Играй!» внизу, чтобы открыть приложение.'
  }).catch(() => {});
});

/* ---------- Запуск + webhook ---------- */

app.listen(PORT, '0.0.0.0', async () => {
  console.log(`Server running on port ${PORT}`);

  try {
    await bot.setWebHook(`${WEBHOOK_URL}/webhook/${BOT_TOKEN}`);
    console.log('Webhook set successfully');
  } catch (error) {
    console.error('Webhook error:', error.message);
  }
});
