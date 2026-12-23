import express from 'express';
import cors from 'cors';

const app = express();
app.use(cors());
app.use(express.json());

const onlineMap = new Map(); // userId -> {room, time}

// Каталог для цен
const GIFT_PRICES = {
  'snow-globe': 250,
  'candy-cane': 120,
  'plush-pepe': 95000,
  'party-sparkler': 30
};

const users = new Map();
const inventories = new Map();

function getUser(id) {
  if(!users.has(id)) users.set(id, { balance: 5000 });
  return users.get(id);
}

app.post('/user/sync', (req, res) => {
  const { userId, room } = req.body;
  onlineMap.set(userId, { room: room || 'menu', time: Date.now() });
  res.json({ ok: true, user: getUser(userId), inventory: inventories.get(userId) || [] });
});

app.get('/online', (req, res) => {
  const now = Date.now();
  let total = 0, mines = 0, upg = 0;
  for(const [id, data] of onlineMap) {
    if(now - data.time < 30000) {
      total++;
      if(data.room === 'mines') mines++;
      if(data.room === 'upgrade') upg++;
    }
  }
  res.json({ count: Math.max(total, 1), minesCount: mines, upgCount: upg });
});

app.post('/heartbeat', (req, res) => {
  onlineMap.set(req.body.userId, { room: req.body.room || 'menu', time: Date.now() });
  res.json({ ok: true });
});

app.post('/cases/open', (req, res) => {
  const { userId, caseId } = req.body;
  const u = getUser(userId);
  const price = caseId === 'pepe' ? 95000 : 24;
  
  if(u.balance < price) return res.json({ ok: false });
  u.balance -= price;

  const slug = caseId === 'pepe' ? 'plush-pepe' : 'snow-globe';
  const item = { id: Math.random().toString(36).substr(2,9), name: slug, slug, price: GIFT_PRICES[slug] || 100 };
  
  const inv = inventories.get(userId) || [];
  inv.unshift(item);
  inventories.set(userId, inv);
  
  res.json({ ok: true, drop: item, balance: u.balance });
});

app.post('/inventory/sell', (req, res) => {
  const { userId, itemId } = req.body;
  const inv = inventories.get(userId) || [];
  const idx = inv.findIndex(x => x.id === itemId);
  if(idx > -1) {
    const u = getUser(userId);
    u.balance += inv[idx].price;
    inv.splice(idx, 1);
    res.json({ ok: true, balance: u.balance });
  } else res.json({ ok: false });
});

app.post('/inventory/sell-all', (req, res) => {
  const { userId } = req.body;
  const inv = inventories.get(userId) || [];
  let earned = 0;
  inv.forEach(it => earned += it.price);
  const u = getUser(userId);
  u.balance += earned;
  inventories.set(userId, []);
  res.json({ ok: true, earned, balance: u.balance });
});

app.post('/mines/start', (req, res) => {
  const u = getUser(req.body.userId);
  u.balance -= req.body.bet;
  res.json({ ok: true });
});

app.post('/mines/step', (req, res) => {
  const isBomb = Math.random() < 0.2;
  res.json({ ok: true, hitBomb: isBomb });
});

app.listen(3000, () => console.log('Server OK'));
