const http = require('node:http');
const { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { q, one, run, initDb, isTurso } = require('./db.js');

try { process.loadEnvFile(); } catch {}

const PORT = Number(process.env.PORT || 3080);
const digest = s => createHash('sha256').update(s).digest('hex');
const rate = new Map();

function makeJoinCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[bytes[i] % chars.length];
  return out;
}

async function ensureJoinCode(t) {
  if (t.join_code && String(t.join_code).trim()) return t.join_code;
  const code = makeJoinCode();
  try {
    await run('UPDATE trips SET join_code=? WHERE id=?', code, t.id);
    t.join_code = code;
  } catch {}
  return code;
}

function slugify(text) {
  const base = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return base || 'agencia';
}

async function generateUniqueSlug(companyName, excludeId = null) {
  const base = slugify(companyName);
  let candidate = base;
  for (let i = 0; i < 10; i++) {
    const existing = excludeId
      ? await one('SELECT id FROM guides WHERE slug=? AND id!=?', candidate, excludeId)
      : await one('SELECT id FROM guides WHERE slug=?', candidate);
    if (!existing) return candidate;
    candidate = `${base}-${randomBytes(2).toString('hex')}`;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

async function ensureGuideSlug(g) {
  if (g.slug && String(g.slug).trim()) return g.slug;
  const slug = await generateUniqueSlug(g.company_name || g.name || 'agencia', g.id);
  try {
    await run('UPDATE guides SET slug=? WHERE id=?', slug, g.id);
    g.slug = slug;
  } catch {}
  return slug;
}

async function configured() {
  const hasPass = await one("SELECT value FROM settings WHERE key='password'");
  if (hasPass) return true;
  const countG = await one("SELECT count(*) AS n FROM guides");
  return Boolean(countG?.n);
}

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  throw e;
}

function str(v, max = 200, field = 'campo') {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) {
    fail(400, `Preencha o campo ${field} corretamente.`);
  }
  return v.trim();
}

function parseStopsPlan(raw) {
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try { arr = JSON.parse(raw); } catch { arr = []; }
  }
  return arr
    .slice(0, 15)
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const label = typeof item.label === 'string' ? item.label.trim().slice(0, 120) : '';
      const minutes = Math.max(1, Math.min(240, Math.round(Number(item.minutes) || 0)));
      if (!label) return null;
      return { label, minutes };
    })
    .filter(Boolean);
}

function tripData(b) {
  const title = str(b.title, 100, 'título');
  const origin = typeof b.origin === 'string' ? b.origin.trim().slice(0, 100) : '';
  const destination = str(b.destination, 100, 'destino');
  const date = str(b.date, 10, 'data de saída');
  const date_return = typeof b.date_return === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date_return.trim())
    ? b.date_return.trim()
    : (typeof b.dateReturn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.dateReturn.trim()) ? b.dateReturn.trim() : '');
  const description = str(b.description, 2000, 'descrição');
  const meeting = str(b.meeting, 300, 'ponto de encontro');
  const trip_type = b.trip_type === 'showcase' || b.tripType === 'showcase' ? 'showcase' : 'group';
  const rawStatus = b.trip_status || b.tripStatus;
  const trip_status = ['upcoming', 'ongoing', 'finished'].includes(rawStatus)
    ? rawStatus
    : (trip_type === 'group' ? 'ongoing' : 'upcoming');
  const price = trip_type === 'group'
    ? (b.price !== undefined && b.price !== '' ? Number(b.price) : 0)
    : Number(b.price || 0);
  const installment_text = typeof b.installment_text === 'string'
    ? b.installment_text.trim().slice(0, 150)
    : (typeof b.installmentText === 'string' ? b.installmentText.trim().slice(0, 150) : '');
  const capacity = Number(b.capacity);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(price) || price < 0 || !Number.isInteger(capacity) || capacity < 1 || capacity > 500) {
    fail(400, 'Confira data, preço e número de vagas.');
  }

  let photos = '[]';
  if (Array.isArray(b.photos)) {
    photos = JSON.stringify(b.photos.slice(0, 3).filter(p => typeof p === 'string' && p.startsWith('data:image/')).map(p => p.slice(0, 900000)));
  } else if (typeof b.photos === 'string' && b.photos.startsWith('[')) {
    try {
      const parsed = JSON.parse(b.photos);
      if (Array.isArray(parsed)) {
        photos = JSON.stringify(parsed.slice(0, 3).filter(p => typeof p === 'string' && p.startsWith('data:image/')).map(p => p.slice(0, 900000)));
      }
    } catch {}
  }

  const stops_plan = JSON.stringify(parseStopsPlan(b.stops_plan || b.stopsPlan));

  return {
    title,
    origin,
    destination,
    date,
    date_return,
    price,
    installment_text,
    capacity,
    description,
    meeting,
    photos,
    stops_plan,
    published: b.published === false ? 0 : 1,
    trip_type,
    trip_status
  };
}

async function getTrip(id) {
  const t = await one('SELECT * FROM trips WHERE id=?', id);
  if (!t) fail(404, 'Viagem não encontrada.');
  return t;
}

async function session(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)guiaup=([a-f0-9]+)/);
  if (!match) return null;
  return await one('SELECT * FROM sessions WHERE token=? AND expires>?', digest(match[1]), Date.now());
}

async function issue(res, role, participant = null, guideId = null) {
  const token = randomBytes(32).toString('hex');
  await run('INSERT INTO sessions VALUES(?,?,?,?,?)', digest(token), role, participant, guideId, Date.now() + 7 * 86400000);
  res.setHeader('Set-Cookie', `guiaup=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
}

function guide(s) {
  if (!s || s.role !== 'guide') fail(403, 'Entre como guia para continuar.');
}

async function count(id) {
  const res = await one('SELECT count(*) AS n FROM participants WHERE trip_id=?', id);
  return res ? res.n : 0;
}

async function syncClient(guideId, name, phone = '') {
  if (!guideId || !name) return;
  const cleanName = name.trim();
  const cleanPhone = (phone || '').trim();
  if (!cleanName) return;
  try {
    let existing = null;
    if (cleanPhone) {
      existing = await one('SELECT id, phone FROM clients WHERE guide_id=? AND (phone=? OR LOWER(name)=LOWER(?)) LIMIT 1', guideId, cleanPhone, cleanName);
    } else {
      existing = await one('SELECT id, phone FROM clients WHERE guide_id=? AND LOWER(name)=LOWER(?) LIMIT 1', guideId, cleanName);
    }
    if (existing) {
      const newPhone = cleanPhone || existing.phone;
      await run('UPDATE clients SET phone=?, updated_at=? WHERE id=?', newPhone, Date.now(), existing.id);
    } else {
      const cid = randomUUID();
      await run(
        'INSERT INTO clients(id,guide_id,name,phone,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        cid, guideId, cleanName, cleanPhone, '', Date.now(), Date.now()
      );
    }
  } catch (err) {
    console.error('Erro ao sincronizar cliente:', err);
  }
}

async function addParticipant(t, b) {
  const currentCount = await count(t.id);
  if (currentCount >= t.capacity) fail(409, 'Esta viagem está lotada.');
  const id = randomUUID();
  const name = str(b.name, 100, 'nome');
  const phone = typeof b.phone === 'string' ? b.phone.trim().slice(0, 30) : '';
  await run('INSERT INTO participants(id,trip_id,name,phone) VALUES(?,?,?,?)', id, t.id, name, phone);
  if (t.guide_id) {
    await syncClient(t.guide_id, name, phone);
  }
  return id;
}

async function body(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 4194304) fail(413, 'Dados muito grandes (limite de 4MB).');
  }
  try {
    return JSON.parse(data || '{}');
  } catch {
    fail(400, 'JSON inválido.');
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: https://*.tile.openstreetmap.org https://unpkg.com; connect-src 'self' https://nominatim.openstreetmap.org https://router.project-osrm.org; object-src 'none'; frame-ancestors 'none'");

  try {
    const u = new URL(req.url, 'http://localhost');
    if (!u.pathname.startsWith('/api/')) {
      const files = {
        '/': 'index.html',
        '/app.js': 'app.js',
        '/styles.css': 'styles.css',
        '/icon.svg': 'icon.svg',
        '/icon-192.png': 'icon-192.png',
        '/icon-512.png': 'icon-512.png',
        '/logo-guiaup.png': 'logo-guiaup.png',
        '/privacidade': 'privacidade.html',
        '/privacidade.html': 'privacidade.html',
        '/.well-known/assetlinks.json': path.join('.well-known', 'assetlinks.json')
      };
      const f = files[u.pathname];
      if (!f) fail(404, 'Não encontrado.');
      res.setHeader('Content-Type', {
        'html': 'text/html; charset=utf-8',
        'js': 'text/javascript; charset=utf-8',
        'css': 'text/css; charset=utf-8',
        'webmanifest': 'application/manifest+json',
        'svg': 'image/svg+xml',
        'png': 'image/png',
        'json': 'application/json; charset=utf-8'
      }[f.split('.').pop()]);
      res.end(fs.readFileSync(path.join(__dirname, 'public', f)));
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) fail(405, 'Método não permitido.');
    if (req.method !== 'GET' && req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (origin.host !== req.headers.host) fail(403, 'Origem não autorizada.');
    }

    const b = req.method === 'GET' ? {} : await body(req);
    const s = await session(req);
    const route = u.pathname;
    let result;

    if (route === '/api/me' && req.method === 'GET') {
      const participant = s?.role === 'guest' ? await one('SELECT * FROM participants WHERE id=?', s.participant_id) : null;
      let guideData = null;
      if (s?.role === 'guide') {
        const g = s.guide_id ? await one('SELECT * FROM guides WHERE id=?', s.guide_id) : null;
        if (g) {
          const slug = await ensureGuideSlug(g);
          guideData = {
            id: g.id,
            name: g.name,
            company_name: g.company_name,
            email: g.email,
            phone: g.phone,
            logo_data: g.logo_data,
            slug,
            plan_type: g.plan_type || 'monthly',
            subscription_status: g.subscription_status,
            trial_ends_at: g.trial_ends_at,
            trial_days_left: Math.max(0, Math.ceil((g.trial_ends_at - Date.now()) / 86400000))
          };
        } else {
          guideData = {
            id: 'legacy',
            name: 'Guia',
            company_name: 'Minha Agência',
            email: 'admin@local',
            phone: '',
            logo_data: '',
            subscription_status: 'active',
            trial_ends_at: Date.now() + 86400000 * 365,
            trial_days_left: 365
          };
        }
      }
      result = {
        configured: await configured(),
        role: s?.role || null,
        participant,
        guide: guideData,
        serverTime: Date.now()
      };
    }
    else if (route === '/api/setup' && req.method === 'POST') {
      if (await configured()) fail(409, 'O guia já foi configurado.');
      const password = str(b.password, 128, 'senha');
      if (password.length < 10) fail(400, 'Use uma senha com pelo menos 10 caracteres.');
      const salt = randomBytes(16).toString('hex');
      await run("INSERT INTO settings VALUES('salt',?)", salt);
      await run("INSERT INTO settings VALUES('password',?)", scryptSync(password, salt, 64).toString('hex'));
      const gid = randomUUID();
      await run(
        "INSERT INTO guides(id,name,company_name,email,password,salt,phone,logo_data,subscription_status,trial_ends_at,created_at,plan_type) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        gid,
        'Guia Administrador',
        'Minha Agência',
        'admin@local',
        scryptSync(password, salt, 64).toString('hex'),
        salt,
        '',
        '',
        'active',
        Date.now() + 86400000 * 365,
        Date.now(),
        'monthly'
      );
      await issue(res, 'guide', null, gid);
      result = { ok: true };
    }
    else if (route === '/api/register' && req.method === 'POST') {
      const name = str(b.name, 100, 'nome do responsável');
      const company_name = str(b.companyName || b.company_name, 100, 'nome da empresa');
      const email = str(b.email, 120, 'e-mail').toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Informe um e-mail válido.');
      const password = str(b.password, 128, 'senha');
      if (password.length < 8) fail(400, 'A senha deve ter pelo menos 8 caracteres.');
      if (await one('SELECT id FROM guides WHERE email=?', email)) fail(409, 'Este e-mail já está cadastrado.');

      const phone = typeof b.phone === 'string' ? b.phone.trim().slice(0, 30) : '';
      const logo_data = typeof b.logoData === 'string' ? b.logoData.trim().slice(0, 1500000) : '';
      const plan_type = (b.planType || b.plan_type) === 'annual' ? 'annual' : 'monthly';
      const purchase_token = typeof b.purchaseToken === 'string' ? b.purchaseToken.trim().slice(0, 1000) : '';
      const sub_status = purchase_token ? 'active' : 'trial';
      const durationDays = purchase_token ? (plan_type === 'annual' ? 365 : 30) : 7;
      const salt = randomBytes(16).toString('hex');
      const hash = scryptSync(password, salt, 64).toString('hex');
      const id = randomUUID();
      const slug = await generateUniqueSlug(company_name);
      const trial_ends_at = Date.now() + durationDays * 86400000;

      await run(
        'INSERT INTO guides(id,name,company_name,email,password,salt,phone,logo_data,subscription_status,trial_ends_at,created_at,plan_type,play_purchase_token,slug) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id,
        name,
        company_name,
        email,
        hash,
        salt,
        phone,
        logo_data,
        sub_status,
        trial_ends_at,
        Date.now(),
        plan_type,
        purchase_token,
        slug
      );
      await issue(res, 'guide', null, id);
      result = {
        ok: true,
        guide: { id, name, company_name, email, phone, logo_data, slug, plan_type, subscription_status: sub_status, trial_days_left: durationDays }
      };
    }
    else if (route === '/api/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress;
      let r = rate.get(ip);
      if (!r || r.until < Date.now()) {
        r = { n: 0, until: Date.now() + 600000 };
        rate.set(ip, r);
      }
      if (r.n >= 15) fail(429, 'Muitas tentativas. Aguarde 10 minutos.');
      r.n++;

      const password = str(b.password, 128, 'senha');
      const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : null;

      if (email) {
        const g = await one('SELECT * FROM guides WHERE email=?', email);
        if (!g) fail(401, 'E-mail ou senha incorretos.');
        const check = scryptSync(password, g.salt, 64).toString('hex');
        if (!timingSafeEqual(Buffer.from(g.password, 'hex'), Buffer.from(check, 'hex'))) {
          fail(401, 'E-mail ou senha incorretos.');
        }
        rate.delete(ip);
        await issue(res, 'guide', null, g.id);
        result = { ok: true };
      } else {
        if (!(await configured())) fail(409, 'Configure o guia primeiro.');
        const storedRow = await one("SELECT value FROM settings WHERE key='password'");
        const saltRow = await one("SELECT value FROM settings WHERE key='salt'");
        let matched = false;
        let gid = null;
        if (storedRow && saltRow) {
          const check = scryptSync(password, saltRow.value, 64).toString('hex');
          if (timingSafeEqual(Buffer.from(storedRow.value, 'hex'), Buffer.from(check, 'hex'))) {
            matched = true;
            const firstG = await one('SELECT id FROM guides LIMIT 1');
            gid = firstG?.id || null;
          }
        }
        if (!matched) {
          const firstGuide = await one('SELECT * FROM guides LIMIT 1');
          if (firstGuide) {
            const check = scryptSync(password, firstGuide.salt, 64).toString('hex');
            if (timingSafeEqual(Buffer.from(firstGuide.password, 'hex'), Buffer.from(check, 'hex'))) {
              matched = true;
              gid = firstGuide.id;
            }
          }
        }
        if (!matched) fail(401, 'Senha incorreta.');
        rate.delete(ip);
        await issue(res, 'guide', null, gid);
        result = { ok: true };
      }
    }
    else if (route === '/api/logout' && req.method === 'POST') {
      if (s) await run('DELETE FROM sessions WHERE token=?', s.token);
      res.setHeader('Set-Cookie', 'guiaup=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
      result = { ok: true };
    }
    else if (route === '/api/guide/profile' && req.method === 'PATCH') {
      guide(s);
      if (!s.guide_id) fail(400, 'Guia não vinculado.');
      const g = await one('SELECT * FROM guides WHERE id=?', s.guide_id);
      if (!g) fail(404, 'Cadastro não encontrado.');

      const name = str(b.name, 100, 'nome do responsável');
      const company_name = str(b.companyName || b.company_name, 100, 'nome da empresa');
      const phone = typeof b.phone === 'string' ? b.phone.trim().slice(0, 30) : g.phone;
      const logo_data = typeof b.logoData === 'string' ? b.logoData.trim().slice(0, 1500000) : (typeof b.logo_data === 'string' ? b.logo_data : g.logo_data);

      await run('UPDATE guides SET name=?, company_name=?, phone=?, logo_data=? WHERE id=?', name, company_name, phone, logo_data, s.guide_id);
      result = { ok: true };
    }
    else if (route === '/api/guide/subscription' && req.method === 'POST') {
      guide(s);
      if (!s.guide_id) fail(400, 'Guia não vinculado.');
      const plan_type = (b.planType || b.plan_type) === 'annual' ? 'annual' : 'monthly';
      const purchase_token = typeof b.purchaseToken === 'string' ? b.purchaseToken.trim().slice(0, 1000) : '';
      const days = plan_type === 'annual' ? 365 : 30;
      await run(
        "UPDATE guides SET subscription_status='active', plan_type=?, play_purchase_token=?, trial_ends_at=? WHERE id=?",
        plan_type, purchase_token, Date.now() + days * 86400000, s.guide_id
      );
      result = { ok: true, status: 'active', plan_type, message: 'Assinatura Google Play Pro ativada com sucesso!' };
    }
    else if (route === '/api/billing/verify' && req.method === 'POST') {
      guide(s);
      if (!s.guide_id) fail(400, 'Guia não vinculado.');
      const purchase_token = str(b.purchaseToken, 1000, 'token de compra');
      const plan_type = (b.planType || b.plan_type) === 'annual' || b.sku === 'guiaup_pro_anual' ? 'annual' : 'monthly';
      const days = plan_type === 'annual' ? 365 : 30;
      await run(
        "UPDATE guides SET subscription_status='active', plan_type=?, play_purchase_token=?, trial_ends_at=? WHERE id=?",
        plan_type, purchase_token, Date.now() + days * 86400000, s.guide_id
      );
      result = { ok: true, status: 'active', plan_type };
    }
    else if (route.startsWith('/api/agency/') && req.method === 'GET') {
      const slugParam = decodeURIComponent(route.slice('/api/agency/'.length)).trim().toLowerCase();
      if (!slugParam) fail(400, 'Agência inválida.');
      const g = await one('SELECT id, name, company_name, phone, logo_data, slug FROM guides WHERE LOWER(slug)=?', slugParam);
      if (!g) fail(404, 'Agência não encontrada.');

      const tripRows = await q(
        'SELECT t.*, g.company_name, g.logo_data FROM trips t LEFT JOIN guides g ON t.guide_id = g.id WHERE t.guide_id = ? AND t.published = 1 ORDER BY t.date',
        g.id
      );
      const ongoingRows = await q(
        `SELECT t.*, g.company_name, g.logo_data, st.id AS stop_id, st.label AS stop_label, st.ends_at AS stop_ends_at, st.duration AS stop_duration, st.cancelled AS stop_cancelled
         FROM trips t
         LEFT JOIN guides g ON t.guide_id = g.id
         LEFT JOIN stops st ON st.trip_id = t.id
         WHERE t.guide_id = ? AND (t.trip_status = 'ongoing' OR (st.id IS NOT NULL AND st.cancelled = 0))
         ORDER BY CASE WHEN st.id IS NOT NULL AND st.cancelled = 0 THEN 0 ELSE 1 END, t.date`,
        g.id
      );

      const tripsList = [];
      for (const t of tripRows) {
        let photosList = [];
        try { photosList = JSON.parse(t.photos || '[]'); } catch {}
        tripsList.push({
          ...t,
          origin: t.origin || '',
          trip_status: t.trip_status || 'upcoming',
          photos: photosList,
          stops_plan: parseStopsPlan(t.stops_plan),
          registered: await count(t.id)
        });
      }

      const ongoingList = [];
      for (const t of ongoingRows) {
        let photosList = [];
        try { photosList = JSON.parse(t.photos || '[]'); } catch {}
        const activeStop = t.stop_id && !t.stop_cancelled ? {
          id: t.stop_id,
          label: t.stop_label,
          ends_at: Number(t.stop_ends_at),
          duration: Number(t.stop_duration),
          cancelled: Number(t.stop_cancelled)
        } : null;
        ongoingList.push({
          id: t.id,
          guide_id: t.guide_id,
          title: t.title,
          origin: t.origin || '',
          destination: t.destination,
          date: t.date,
          date_return: t.date_return || '',
          price: t.price,
          installment_text: t.installment_text || '',
          capacity: t.capacity,
          description: t.description,
          meeting: t.meeting,
          photos: photosList,
          stops_plan: parseStopsPlan(t.stops_plan),
          published: t.published,
          trip_type: t.trip_type,
          trip_status: t.trip_status || 'upcoming',
          join_code: await ensureJoinCode(t),
          live_lat: t.live_lat ?? null,
          live_lng: t.live_lng ?? null,
          live_updated_at: t.live_updated_at ?? null,
          company_name: g.company_name,
          logo_data: g.logo_data || '',
          registered: await count(t.id),
          active_stop: activeStop
        });
      }

      result = {
        agency: {
          id: g.id,
          name: g.name,
          company_name: g.company_name,
          phone: g.phone || '',
          logo_data: g.logo_data || '',
          slug: g.slug
        },
        trips: tripsList,
        ongoing: ongoingList,
        serverTime: Date.now()
      };
    }
    else if (route === '/api/trips/ongoing' && req.method === 'GET') {
      const agencySlug = (u.searchParams.get('agency') || '').trim().toLowerCase();
      let agencyGuide = null;
      if (agencySlug) {
        agencyGuide = await one('SELECT id FROM guides WHERE LOWER(slug)=?', agencySlug);
      }

      let rows;
      if (agencyGuide) {
        rows = await q(
          `SELECT t.*, g.company_name, g.logo_data, st.id AS stop_id, st.label AS stop_label, st.ends_at AS stop_ends_at, st.duration AS stop_duration, st.cancelled AS stop_cancelled
           FROM trips t
           LEFT JOIN guides g ON t.guide_id = g.id
           LEFT JOIN stops st ON st.trip_id = t.id
           WHERE t.guide_id = ?
             AND (t.trip_status = 'ongoing' OR (st.id IS NOT NULL AND st.cancelled = 0))
           ORDER BY CASE WHEN st.id IS NOT NULL AND st.cancelled = 0 THEN 0 ELSE 1 END, t.date`,
          agencyGuide.id
        );
      } else if (s?.role === 'guide') {
        rows = s.guide_id
          ? await q(
            `SELECT t.*, g.company_name, g.logo_data, st.id AS stop_id, st.label AS stop_label, st.ends_at AS stop_ends_at, st.duration AS stop_duration, st.cancelled AS stop_cancelled
             FROM trips t
             LEFT JOIN guides g ON t.guide_id = g.id
             LEFT JOIN stops st ON st.trip_id = t.id
             WHERE (t.guide_id = ? OR t.guide_id IS NULL)
               AND (t.trip_status = 'ongoing' OR t.trip_type = 'group' OR (st.id IS NOT NULL AND st.cancelled = 0))
             ORDER BY CASE WHEN st.id IS NOT NULL AND st.cancelled = 0 THEN 0 ELSE 1 END, t.date`,
            s.guide_id
          )
          : await q(
            `SELECT t.*, g.company_name, g.logo_data, st.id AS stop_id, st.label AS stop_label, st.ends_at AS stop_ends_at, st.duration AS stop_duration, st.cancelled AS stop_cancelled
             FROM trips t
             LEFT JOIN guides g ON t.guide_id = g.id
             LEFT JOIN stops st ON st.trip_id = t.id
             WHERE t.trip_status = 'ongoing' OR t.trip_type = 'group' OR (st.id IS NOT NULL AND st.cancelled = 0)
             ORDER BY CASE WHEN st.id IS NOT NULL AND st.cancelled = 0 THEN 0 ELSE 1 END, t.date`
          );
      } else {
        let guestTripId = null;
        if (s?.role === 'guest' && s.participant_id) {
          const part = await one('SELECT trip_id FROM participants WHERE id=?', s.participant_id);
          guestTripId = part?.trip_id || null;
        }
        rows = await q(
          `SELECT t.*, g.company_name, g.logo_data, st.id AS stop_id, st.label AS stop_label, st.ends_at AS stop_ends_at, st.duration AS stop_duration, st.cancelled AS stop_cancelled
           FROM trips t
           LEFT JOIN guides g ON t.guide_id = g.id
           LEFT JOIN stops st ON st.trip_id = t.id
           WHERE (t.published = 1 AND (t.trip_status = 'ongoing' OR (st.id IS NOT NULL AND st.cancelled = 0)))
              OR (? IS NOT NULL AND t.id = ?)
           ORDER BY CASE WHEN t.id = ? THEN 0 WHEN st.id IS NOT NULL AND st.cancelled = 0 THEN 1 ELSE 2 END, t.date`,
          guestTripId, guestTripId, guestTripId
        );
      }

      const list = [];
      for (const t of rows) {
        let photosList = [];
        try { photosList = JSON.parse(t.photos || '[]'); } catch {}
        const stopsPlan = parseStopsPlan(t.stops_plan);
        const reg = await count(t.id);
        const joinCode = await ensureJoinCode(t);
        const activeStop = t.stop_id && !t.stop_cancelled ? {
          id: t.stop_id,
          label: t.stop_label,
          ends_at: Number(t.stop_ends_at),
          duration: Number(t.stop_duration),
          cancelled: Number(t.stop_cancelled)
        } : null;

        list.push({
          id: t.id,
          guide_id: t.guide_id,
          title: t.title,
          origin: t.origin || '',
          destination: t.destination,
          date: t.date,
          date_return: t.date_return || '',
          price: t.price,
          installment_text: t.installment_text || '',
          capacity: t.capacity,
          description: t.description,
          meeting: t.meeting,
          photos: photosList,
          stops_plan: stopsPlan,
          published: t.published,
          trip_type: t.trip_type,
          trip_status: t.trip_status || 'upcoming',
          join_code: joinCode,
          live_lat: t.live_lat ?? null,
          live_lng: t.live_lng ?? null,
          live_updated_at: t.live_updated_at ?? null,
          company_name: t.company_name || 'Agência GuiaUp',
          logo_data: t.logo_data || '',
          registered: reg,
          active_stop: activeStop
        });
      }
      result = { trips: list, serverTime: Date.now() };
    }
    else if (route === '/api/trips' && req.method === 'GET') {
      const agencySlug = (u.searchParams.get('agency') || '').trim().toLowerCase();
      let agencyGuide = null;
      if (agencySlug) {
        agencyGuide = await one('SELECT id FROM guides WHERE LOWER(slug)=?', agencySlug);
      }

      let trips;
      if (agencyGuide) {
        trips = await q(
          'SELECT t.*, g.company_name, g.logo_data FROM trips t LEFT JOIN guides g ON t.guide_id = g.id WHERE t.guide_id = ? AND t.published = 1 ORDER BY t.date',
          agencyGuide.id
        );
      } else if (s?.role === 'guide') {
        trips = s.guide_id
          ? await q('SELECT t.*, g.company_name, g.logo_data FROM trips t LEFT JOIN guides g ON t.guide_id = g.id WHERE t.guide_id = ? OR t.guide_id IS NULL ORDER BY t.date', s.guide_id)
          : await q('SELECT t.*, g.company_name, g.logo_data FROM trips t LEFT JOIN guides g ON t.guide_id = g.id ORDER BY t.date');
      } else {
        trips = await q('SELECT t.*, g.company_name, g.logo_data FROM trips t LEFT JOIN guides g ON t.guide_id = g.id WHERE t.published = 1 ORDER BY t.date');
      }

      const list = [];
      for (const t of trips) {
        let photosList = [];
        try { photosList = JSON.parse(t.photos || '[]'); } catch {}
        const stopsPlan = parseStopsPlan(t.stops_plan);
        const reg = await count(t.id);
        const joinCode = s?.role === 'guide' ? await ensureJoinCode(t) : (t.join_code || '');
        const stopRow = await one('SELECT * FROM stops WHERE trip_id=? AND cancelled=0', t.id);
        list.push({
          ...t,
          origin: t.origin || '',
          trip_status: t.trip_status || 'upcoming',
          join_code: joinCode,
          photos: photosList,
          stops_plan: stopsPlan,
          active_stop: stopRow || null,
          registered: reg
        });
      }
      result = list;
    }
    else if (route === '/api/trips' && req.method === 'POST') {
      guide(s);
      if (s.guide_id) {
        const g = await one('SELECT * FROM guides WHERE id=?', s.guide_id);
        if (g && g.subscription_status === 'trial' && g.trial_ends_at < Date.now()) {
          fail(402, 'Seu período de teste grátis terminou. Ative o Plano Pro para cadastrar novas viagens.');
        }
      }
      const t = tripData(b);
      const id = randomUUID();
      const join_code = makeJoinCode();
      await run(
        'INSERT INTO trips(id,guide_id,title,origin,destination,date,date_return,price,installment_text,capacity,description,meeting,photos,stops_plan,published,trip_type,trip_status,join_code) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id,
        s.guide_id || null,
        t.title,
        t.origin,
        t.destination,
        t.date,
        t.date_return,
        t.price,
        t.installment_text,
        t.capacity,
        t.description,
        t.meeting,
        t.photos,
        t.stops_plan,
        t.published,
        t.trip_type,
        t.trip_status,
        join_code
      );
      result = { id, join_code };
    }
    else if (route === '/api/traveler/connect' && req.method === 'POST') {
      if (s?.role === 'guide') fail(400, 'Saia do Painel do Guia ou abra em janela anônima para testar como viajante.');
      const code = str(b.code, 20, 'código da viagem').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const name = str(b.name, 100, 'seu nome');
      const phone = typeof b.phone === 'string' ? b.phone.trim().slice(0, 30) : '';
      const t = await one('SELECT * FROM trips WHERE UPPER(join_code)=?', code);
      if (!t) fail(404, 'Código da viagem não encontrado. Confira com o seu guia.');

      let existing = null;
      if (phone) {
        existing = await one('SELECT id FROM participants WHERE trip_id=? AND (phone=? OR LOWER(name)=LOWER(?)) LIMIT 1', t.id, phone, name);
      } else {
        existing = await one('SELECT id FROM participants WHERE trip_id=? AND LOWER(name)=LOWER(?) LIMIT 1', t.id, name);
      }

      const pid = existing ? existing.id : await addParticipant(t, { name, phone });
      await issue(res, 'guest', pid);
      result = { ok: true, tripId: t.id, participantId: pid };
    }
    else if (route === '/api/access' && req.method === 'POST') {
      if (s?.role === 'guide') fail(400, 'Abra o acesso do participante em uma janela privada.');
      const link = await one('SELECT * FROM participant_links WHERE token=? AND expires>?', digest(str(b.token, 100, 'token')), Date.now());
      if (!link) fail(403, 'Link inválido ou expirado. Peça um novo link ao guia.');
      await issue(res, 'guest', link.participant_id);
      result = { ok: true };
    }
    else if (route === '/api/join' && req.method === 'POST') {
      if (!(await configured())) fail(409, 'Aguarde o guia configurar o app.');
      const t = await getTrip(str(b.tripId, 50, 'viagem'));
      if (!t.published) fail(404, 'Viagem indisponível.');
      if (s?.role === 'guide') fail(400, 'Use uma janela privada para entrar como participante.');
      if (s?.participant_id) fail(409, 'Você já está cadastrado neste navegador.');
      const id = await addParticipant(t, b);
      await issue(res, 'guest', id);
      result = { id };
    }
    else if (route.startsWith('/api/clients')) {
      guide(s);
      if (!s.guide_id) fail(400, 'Guia não vinculado.');
      const clientMatch = route.match(/^\/api\/clients(?:\/([a-z0-9-]+))?$/);
      if (!clientMatch) fail(404, 'Rota de clientes não encontrada.');
      const cid = clientMatch[1];

      if (!cid && req.method === 'GET') {
        const rows = await q(
          `SELECT c.*, 
            (SELECT count(DISTINCT p.trip_id) 
             FROM participants p 
             JOIN trips t ON p.trip_id = t.id 
             WHERE t.guide_id = c.guide_id 
               AND (LOWER(p.name) = LOWER(c.name) OR (c.phone != '' AND p.phone = c.phone))
            ) AS trips_count 
           FROM clients c 
           WHERE c.guide_id = ? 
           ORDER BY c.name`,
          s.guide_id
        );
        result = rows;
      }
      else if (!cid && req.method === 'POST') {
        const name = str(b.name, 100, 'nome do cliente');
        const phone = typeof b.phone === 'string' ? b.phone.trim().slice(0, 30) : '';
        const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 500) : '';
        const id = randomUUID();
        await run(
          'INSERT INTO clients(id,guide_id,name,phone,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
          id, s.guide_id, name, phone, notes, Date.now(), Date.now()
        );
        result = { id, ok: true };
      }
      else if (cid && req.method === 'PATCH') {
        const existing = await one('SELECT id FROM clients WHERE id=? AND guide_id=?', cid, s.guide_id);
        if (!existing) fail(404, 'Cliente não encontrado.');
        const name = str(b.name, 100, 'nome do cliente');
        const phone = typeof b.phone === 'string' ? b.phone.trim().slice(0, 30) : '';
        const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 500) : '';
        await run('UPDATE clients SET name=?, phone=?, notes=?, updated_at=? WHERE id=? AND guide_id=?', name, phone, notes, Date.now(), cid, s.guide_id);
        result = { ok: true };
      }
      else if (cid && req.method === 'DELETE') {
        await run('DELETE FROM clients WHERE id=? AND guide_id=?', cid, s.guide_id);
        result = { ok: true };
      }
      else {
        fail(405, 'Método não permitido.');
      }
    }
    else {
      const m = route.match(/^\/api\/trips\/([a-z0-9-]+)(?:\/(state|participants|stop|messages|traveler-message|location|presence|access|import-clients|status))?$/);
      if (!m) fail(404, 'Operação não encontrada.');
      const id = m[1], t = await getTrip(id), action = m[2];

      if (!action && req.method === 'PATCH') {
        guide(s);
        const v = tripData(b);
        const currentCount = await count(id);
        if (v.capacity < currentCount) fail(409, 'Há mais inscritos do que o limite informado.');
        await run(
          'UPDATE trips SET title=?,origin=?,destination=?,date=?,date_return=?,price=?,installment_text=?,capacity=?,description=?,meeting=?,photos=?,stops_plan=?,published=?,trip_type=?,trip_status=? WHERE id=?',
          v.title, v.origin, v.destination, v.date, v.date_return, v.price, v.installment_text, v.capacity, v.description, v.meeting, v.photos, v.stops_plan, v.published, v.trip_type, v.trip_status, id
        );
        result = { ok: true };
      }
      else if (action === 'status' && req.method === 'PATCH') {
        guide(s);
        const nextStatus = ['upcoming', 'ongoing', 'finished'].includes(b.trip_status) ? b.trip_status : 'ongoing';
        await run('UPDATE trips SET trip_status=? WHERE id=?', nextStatus, id);
        result = { ok: true, trip_status: nextStatus };
      }
      else if (action === 'state' && req.method === 'GET') {
        if (s?.role !== 'guide' && (!s?.participant_id || (await one('SELECT trip_id FROM participants WHERE id=?', s.participant_id))?.trip_id !== id)) {
          fail(403, 'Cadastre-se nesta viagem para acessar.');
        }
        const guideInfo = t.guide_id ? await one('SELECT name, company_name, phone, logo_data FROM guides WHERE id=?', t.guide_id) : null;
        let photosList = [];
        try { photosList = JSON.parse(t.photos || '[]'); } catch {}
        const stopsPlan = parseStopsPlan(t.stops_plan);
        const reg = await count(id);
        const joinCode = await ensureJoinCode(t);
        const stopRow = await one('SELECT * FROM stops WHERE trip_id=?', id);
        const messagesRows = s?.role === 'guide'
          ? await q('SELECT * FROM messages WHERE trip_id=? ORDER BY created_at DESC LIMIT 80', id)
          : await q(
            "SELECT * FROM messages WHERE trip_id=? AND (channel='group' OR channel IS NULL OR channel='' OR (channel='private' AND participant_id=?)) ORDER BY created_at DESC LIMIT 80",
            id, s?.participant_id || ''
          );

        result = {
          trip: {
            ...t,
            origin: t.origin || '',
            trip_status: t.trip_status || 'upcoming',
            join_code: joinCode,
            live_lat: t.live_lat ?? null,
            live_lng: t.live_lng ?? null,
            live_updated_at: t.live_updated_at ?? null,
            photos: photosList,
            stops_plan: stopsPlan,
            registered: reg
          },
          company: guideInfo ? {
            name: guideInfo.company_name,
            guide_name: guideInfo.name,
            phone: guideInfo.phone,
            logo: guideInfo.logo_data
          } : null,
          stop: stopRow || null,
          messages: messagesRows,
          serverTime: Date.now()
        };
      }
      else if (action === 'participants' && req.method === 'GET') {
        guide(s);
        result = await q('SELECT * FROM participants WHERE trip_id=? ORDER BY name', id);
      }
      else if (action === 'participants' && req.method === 'POST') {
        guide(s);
        if (Array.isArray(b.participants)) {
          const added = [];
          for (const item of b.participants) {
            if (item && typeof item.name === 'string' && item.name.trim()) {
              try {
                const pid = await addParticipant(t, item);
                added.push(pid);
              } catch (err) {
                if (err.status === 409) break;
              }
            }
          }
          result = { ids: added, count: added.length };
        } else if (typeof b.batchText === 'string') {
          const lines = b.batchText.split('\n').map(l => l.trim()).filter(Boolean);
          const added = [];
          for (const line of lines) {
            let name = line;
            let phone = '';
            const match = line.match(/^([^,-]+)[,-]\s*(.+)$/);
            if (match) {
              name = match[1].trim();
              phone = match[2].trim();
            }
            try {
              const pid = await addParticipant(t, { name, phone });
              added.push(pid);
            } catch (err) {
              if (err.status === 409) break;
            }
          }
          result = { ids: added, count: added.length };
        } else {
          result = { id: await addParticipant(t, b) };
        }
      }
      else if (action === 'participants' && req.method === 'DELETE') {
        guide(s);
        const pid = str(b.id || b.participantId, 50, 'participante');
        await run('DELETE FROM participant_links WHERE participant_id=?', pid);
        await run('DELETE FROM sessions WHERE participant_id=?', pid);
        await run('DELETE FROM participants WHERE id=? AND trip_id=?', pid, id);
        result = { ok: true };
      }
      else if (action === 'import-clients' && req.method === 'POST') {
        guide(s);
        const clientIds = Array.isArray(b.clientIds) ? b.clientIds : [];
        let addedCount = 0;
        for (const clientId of clientIds) {
          const clientRow = await one('SELECT name, phone FROM clients WHERE id=? AND guide_id=?', clientId, s.guide_id);
          if (clientRow) {
            try {
              await addParticipant(t, { name: clientRow.name, phone: clientRow.phone });
              addedCount++;
            } catch (err) {
              if (err.status === 409) break;
            }
          }
        }
        result = { ok: true, count: addedCount };
      }
      else if (action === 'access' && req.method === 'POST') {
        guide(s);
        const pid = str(b.id, 50, 'participante');
        if (!(await one('SELECT id FROM participants WHERE id=? AND trip_id=?', pid, id))) fail(404, 'Participante não encontrado.');
        const token = randomBytes(32).toString('hex');
        await run('INSERT INTO participant_links VALUES(?,?,?)', digest(token), pid, Date.now() + 7 * 86400000);
        result = { token };
      }
      else if (action === 'presence' && req.method === 'POST') {
        const pid = str(b.id, 50, 'participante');
        if (s?.role !== 'guide' && s?.participant_id !== pid) fail(403, 'Acesso negado.');
        if (!(await one('SELECT id FROM participants WHERE id=? AND trip_id=?', pid, id))) fail(404, 'Participante não encontrado.');
        await run('UPDATE participants SET present=? WHERE id=?', b.present ? 1 : 0, pid);
        result = { ok: true };
      }
      else if (action === 'stop' && req.method === 'POST') {
        guide(s);
        if (b.cancel) {
          await run('UPDATE stops SET cancelled=1 WHERE trip_id=?', id);
          result = { ok: true };
        } else {
          const seconds = Number(b.seconds);
          if (!Number.isInteger(seconds) || seconds < 5 || seconds > 14400) {
            fail(400, 'A parada deve durar entre 5 segundos e 4 horas.');
          }
          const label = str(b.label, 200, 'motivo da parada');
          const end = Date.now() + seconds * 1000;
          await run('UPDATE participants SET present=0 WHERE trip_id=?', id);
          await run(
            'INSERT INTO stops VALUES(?,?,?,?,?,0) ON CONFLICT(trip_id) DO UPDATE SET id=excluded.id,label=excluded.label,ends_at=excluded.ends_at,duration=excluded.duration,cancelled=0',
            id, randomUUID(), label, end, seconds
          );
          result = { endsAt: end };
        }
      }
      else if (action === 'location' && req.method === 'POST') {
        guide(s);
        if (b.stop) {
          await run('UPDATE trips SET live_lat=NULL, live_lng=NULL, live_updated_at=NULL WHERE id=?', id);
          result = { ok: true, active: false };
        } else {
          const lat = Number(b.lat);
          const lng = Number(b.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            fail(400, 'Coordenadas GPS inválidas.');
          }
          const now = Date.now();
          await run('UPDATE trips SET live_lat=?, live_lng=?, live_updated_at=? WHERE id=?', lat, lng, now, id);
          result = { ok: true, active: true, lat, lng, updatedAt: now };
        }
      }
      else if (action === 'messages' && req.method === 'POST') {
        guide(s);
        const gInfo = s.guide_id ? await one('SELECT name FROM guides WHERE id=?', s.guide_id) : null;
        const channel = b.channel === 'private' ? 'private' : 'group';
        const participantId = channel === 'private' ? String(b.participantId || '').trim().slice(0, 60) : '';
        if (channel === 'private' && !participantId) fail(400, 'Selecione um viajante para enviar mensagem privada.');
        const photoData = typeof b.photoData === 'string' && b.photoData.startsWith('data:image/')
          ? b.photoData.slice(0, 900000)
          : '';
        const text = typeof b.text === 'string' ? b.text.trim().slice(0, 1000) : '';
        if (!text && !photoData) fail(400, 'Escreva uma mensagem ou envie uma foto.');
        await run(
          'INSERT INTO messages(id,trip_id,text,created_at,sender_role,sender_name,channel,participant_id,photo_data) VALUES(?,?,?,?,?,?,?,?,?)',
          randomUUID(), id, text, Date.now(), 'guide', gInfo?.name || 'Guia da viagem', channel, participantId, photoData
        );
        result = { ok: true };
      }
      else if (action === 'traveler-message' && req.method === 'POST') {
        if (s?.role !== 'guest' || !s.participant_id) fail(403, 'Conecte-se na viagem como viajante para enviar recado.');
        const part = await one('SELECT id, trip_id, name FROM participants WHERE id=?', s.participant_id);
        if (!part || part.trip_id !== id) fail(403, 'Você não faz parte desta viagem.');
        const channel = b.channel === 'private' ? 'private' : 'group';
        const participantId = channel === 'private' ? part.id : '';
        const photoData = typeof b.photoData === 'string' && b.photoData.startsWith('data:image/')
          ? b.photoData.slice(0, 900000)
          : '';
        const text = typeof b.text === 'string' ? b.text.trim().slice(0, 500) : '';
        if (!text && !photoData) fail(400, 'Escreva uma mensagem ou envie uma foto.');
        await run(
          'INSERT INTO messages(id,trip_id,text,created_at,sender_role,sender_name,channel,participant_id,photo_data) VALUES(?,?,?,?,?,?,?,?,?)',
          randomUUID(), id, text, Date.now(), 'traveler', part.name, channel, participantId, photoData
        );
        result = { ok: true };
      }
      else {
        fail(405, 'Operação não permitida.');
      }
    }

    res.end(JSON.stringify(result));
  } catch (e) {
    res.statusCode = e.status || 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: e.status ? e.message : 'Não foi possível concluir. Tente novamente.' }));
    if (!e.status) console.error(e);
  }
});

initDb().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`GuiaUp em http://localhost:${PORT} • Banco: ${isTurso ? 'Turso Cloud (AWS SP)' : 'SQLite Local'}`);
  });
}).catch(err => {
  console.error('Falha ao inicializar o banco de dados:', err);
  process.exit(1);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
