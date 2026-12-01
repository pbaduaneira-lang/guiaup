const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const modalContent = document.querySelector('#modal-content');

const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=br.com.guiaup.www.twa';

// Bloqueia qualquer prompt de instalação PWA no navegador (app exclusivo via Google Play)
window.addEventListener('beforeinstallprompt', ev => {
  ev.preventDefault();
});

let me = {};
let trips = [];
let ongoingTrips = [];
let agencyContext = null;
let view = 'home';
let activeId = null;
let state = null;
let participants = [];
let offset = 0;
let connected = false;
let lastSync = 0;
let audio = null;
let sound = false;
let polling = false;
let tempLogo = '';
let tempPhotos = ['', '', ''];
let tempStops = [];
let guideTab = 'groups';
let presenceFilter = 'all';
let chatTab = 'group';
let privateTargetId = '';
let chatPhotoDraft = '';
let lastMsgId = '';
let clients = [];
let clientSearch = '';
let futureSearch = '';
let selectedPlan = 'monthly';
let signupStep = 1;
let tripMap = null;
let tripMapKey = '';
let busMarker = null;
let routePoints = [];
let gpsWatchId = null;
let simTimer = null;
const geoCache = new Map();

const PLANS = {
  monthly: {
    id: 'monthly',
    sku: 'guiaup_pro_mensal',
    name: 'Plano Guia Pro Mensal',
    priceLabel: 'R$ 39,90',
    period: '/ mês',
    subtitle: 'Teste grátis por 7 dias na Google Play. Cancele quando quiser.',
    badge: 'Mais Popular · 7 Dias Grátis'
  },
  annual: {
    id: 'annual',
    sku: 'guiaup_pro_anual',
    name: 'Plano Anual Agência',
    priceLabel: 'R$ 349,00',
    period: '/ ano',
    subtitle: 'Equivalente a R$ 29,08/mês (economia de 25%).',
    badge: 'Economize 25%'
  }
};

const e = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = v => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const date = v => {
  if (!v) return '';
  return new Date(v + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
};
const button = (action, label, cls = '', extra = '') => `<button class="button ${cls}" data-action="${action}" ${extra}>${label}</button>`;

function isNativeAndroidApp() {
  const ref = document.referrer || '';
  const isStandalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  return ref.startsWith('android-app://br.com.guiaup.www.twa') || isStandalone;
}

function setupPlayStoreBar() {
  const bar = document.querySelector('#play-store-bar');
  if (!bar) return;
  if (isNativeAndroidApp() || sessionStorage.getItem('guiaup-play-bar-dismissed')) {
    bar.hidden = true;
  } else {
    bar.hidden = false;
  }
}

function updateActiveTab(tabName) {
  document.querySelectorAll('.mobile-tabbar .tabbar-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
}

function vibrateDevice(pattern) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch { }
}

function playToneSequence(notes) {
  if (!sound || !audio) return;
  audio.resume().then(() => {
    let t = audio.currentTime;
    for (const [freq, dur, gap] of notes) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.24, t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      t += dur + (gap || 0.08);
    }
  }).catch(() => { });
}

function triggerAlert(level) {
  if (level === 'test') {
    playToneSequence([[784, 0.14, 0.06], [1046, 0.18, 0.05]]);
    vibrateDevice([120]);
  } else if (level === 'warn5') {
    playToneSequence([[660, 0.18, 0.1], [660, 0.18, 0.1]]);
    vibrateDevice([220, 100, 220]);
    toast('⏰ Faltam 5 minutos para encerrar a parada!');
  } else if (level === 'warn1') {
    playToneSequence([[880, 0.18, 0.09], [880, 0.18, 0.09], [988, 0.22, 0.09]]);
    vibrateDevice([300, 100, 300, 100, 300]);
    toast('⚠️ Atenção! Falta 1 minuto para voltar ao ônibus!');
  } else if (level === 'expired') {
    playToneSequence([
      [880, 0.22, 0.1],
      [1046, 0.22, 0.1],
      [880, 0.22, 0.1],
      [1046, 0.35, 0.1]
    ]);
    vibrateDevice([500, 150, 500, 150, 700, 150, 700]);
    toast('🔔 A parada terminou! Hora de voltar ao ônibus!');
  }
}

async function startGooglePlayPurchase(planId) {
  const plan = PLANS[planId] || PLANS.monthly;
  if (!('getDigitalGoodsService' in window) || !('PaymentRequest' in window)) {
    return { purchaseToken: '', viaPlayBilling: false };
  }
  try {
    const service = await window.getDigitalGoodsService('https://play.google.com/billing');
    if (!service) return { purchaseToken: '', viaPlayBilling: false };

    const details = await service.getDetails([plan.sku]);
    if (!details || !details.length) {
      return { purchaseToken: '', viaPlayBilling: false };
    }

    const request = new PaymentRequest(
      [{ supportedMethods: 'https://play.google.com/billing', data: { sku: plan.sku } }],
      { total: { label: plan.name, amount: { currency: 'BRL', value: plan.id === 'annual' ? '349.00' : '39.90' } } }
    );
    const response = await request.show();
    const { purchaseToken } = response.details || {};
    await response.complete('success');
    if (purchaseToken && typeof service.acknowledge === 'function') {
      try { await service.acknowledge(purchaseToken, 'onetime'); } catch {}
    }
    return { purchaseToken: purchaseToken || '', viaPlayBilling: Boolean(purchaseToken) };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Pagamento na Google Play cancelado.');
    }
    return { purchaseToken: '', viaPlayBilling: false };
  }
}

async function enableAlerts() {
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    await audio.resume();
    sound = true;
    triggerAlert('test');
    document.querySelectorAll('[data-action="sound"]').forEach(btn => {
      btn.textContent = '🔔 Som e Vibração Ativados ✓';
    });
    toast('Som e vibração ativados! Você será avisado aos 5 min, 1 min e ao zerar.');
  } catch {
    toast('Não foi possível ativar o som neste dispositivo.');
  }
}

function checkStopMilestones(stopId, remaining, duration) {
  if (!stopId) return;
  if (duration >= 360 && remaining <= 300 && remaining > 60) {
    const k5 = 'guiaup-warn5-' + stopId;
    if (!sessionStorage.getItem(k5)) {
      sessionStorage.setItem(k5, '1');
      triggerAlert('warn5');
    }
  }
  if (duration >= 90 && remaining <= 60 && remaining > 0) {
    const k1 = 'guiaup-warn1-' + stopId;
    if (!sessionStorage.getItem(k1)) {
      sessionStorage.setItem(k1, '1');
      triggerAlert('warn1');
    }
  }
  if (remaining === 0) {
    const k0 = 'guiaup-alarm-' + stopId;
    if (!sessionStorage.getItem(k0)) {
      sessionStorage.setItem(k0, '1');
      triggerAlert('expired');
    }
  }
}

async function loadClients() {
  if (me.role !== 'guide') return [];
  try {
    clients = await api('/clients');
    return clients;
  } catch {
    clients = [];
    return [];
  }
}

async function api(url, method = 'GET', data) {
  const r = await fetch('/api' + url, {
    method,
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined
  });
  const v = await r.json();
  if (!r.ok) throw Error(v.error || 'Erro de conexão.');
  return v;
}

function toast(t) {
  const el = document.querySelector('#toast');
  el.textContent = t;
  el.classList.add('show');
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => el.classList.remove('show'), 4500);
}

function open(html) {
  modalContent.innerHTML = html;
  if (!modal.open) {
    modal.showModal();
  }
  modal.scrollTop = 0;
  document.body.classList.add('modal-open');
}

function close() {
  if (modal.open) {
    modal.close();
  }
  modalContent.innerHTML = '';
  document.body.classList.remove('modal-open');
}

modal.addEventListener('close', () => {
  document.body.classList.remove('modal-open');
});

modal.addEventListener('click', ev => {
  const rect = modal.getBoundingClientRect();
  const isInDialog = (
    rect.top <= ev.clientY && ev.clientY <= rect.top + rect.height &&
    rect.left <= ev.clientX && ev.clientX <= rect.left + rect.width
  );
  if (!isInDialog) {
    close();
  }
});

function processImage(file, maxDim, quality, callback) {
  if (!file || !file.type.startsWith('image/')) {
    toast('Por favor, selecione um arquivo de imagem.');
    return;
  }
  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => {
      let w = img.width, h = img.height;
      if (w > h && w > maxDim) {
        h = Math.round((h * maxDim) / w);
        w = maxDim;
      } else if (h > maxDim) {
        w = Math.round((w * maxDim) / h);
        h = maxDim;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      callback(canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', quality));
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function renderLogoPicker(currentLogo = '') {
  tempLogo = currentLogo || '';
  return `
    <label>Ícone / Logo da Empresa</label>
    <div class="logo-picker-box" id="logo-dropzone">
      <input type="file" id="logo-file-input" accept="image/*">
      <div class="logo-picker-content" id="logo-picker-content">
        ${tempLogo ? `
          <img src="${tempLogo}" class="logo-preview-thumb" alt="Prévia da logo">
          <span class="logo-picker-text">Clique para trocar a logo</span>
          <span class="logo-picker-sub">Sua marca aparecerá nos links dos passageiros</span>
          <button type="button" class="logo-clear-btn" data-action="clear-logo">Remover logo</button>
        ` : `
          <div class="logo-picker-icon">🏢</div>
          <span class="logo-picker-text">Clique para carregar a logo da sua empresa</span>
          <span class="logo-picker-sub">Formatos PNG, JPG ou SVG recomendados</span>
        `}
      </div>
    </div>
  `;
}

function renderTripPhotoSlots() {
  return `
    <label>Fotos do Destino (Até 3 fotos da viagem)</label>
    <p class="hint" style="margin-top:-3px;margin-bottom:8px;">Fotos reais atraem muito mais participantes. A primeira foto será a capa da viagem.</p>
    <div class="trip-photos-grid">
      ${[0, 1, 2].map(i => `
        <div class="photo-slot" data-index="${i}">
          <input type="file" class="trip-photo-input" data-index="${i}" accept="image/*">
          ${tempPhotos[i] ? `
            <img src="${tempPhotos[i]}" class="photo-slot-img" alt="Foto ${i + 1}">
            <span class="photo-slot-badge">${i === 0 ? 'Capa Principal' : 'Foto ' + (i + 1)}</span>
            <button type="button" class="photo-slot-remove" data-action="remove-photo" data-index="${i}" title="Remover foto">✕</button>
          ` : `
            <div class="photo-slot-icon">📷</div>
            <div class="photo-slot-text">${i === 0 ? '+ Foto Capa' : '+ Foto ' + (i + 1)}</div>
          `}
        </div>
      `).join('')}
    </div>
  `;
}

function setupTripPhotoEvents() {
  document.querySelectorAll('.trip-photo-input').forEach(input => {
    input.addEventListener('change', ev => {
      const idx = Number(ev.target.dataset.index);
      const file = ev.target.files[0];
      if (file) {
        processImage(file, 800, 0.85, compressed => {
          tempPhotos[idx] = compressed;
          const container = document.querySelector('#trip-photos-container');
          if (container) {
            container.innerHTML = renderTripPhotoSlots();
            setupTripPhotoEvents();
          }
        });
      }
    });
  });
}

function renderStopsBuilder() {
  return `
    <label>Paradas e Tempos da Viagem (Opcional)</label>
    <p class="hint" style="margin-top:-3px;margin-bottom:6px;">Relacione as paradas previstas e quantos minutos cada uma dura. Depois você dispara a contagem com 1 toque!</p>
    <div class="stops-builder">
      ${tempStops.length ? tempStops.map((st, idx) => `
        <div class="stops-builder-row">
          <input type="text" class="stop-plan-label" data-idx="${idx}" value="${e(st.label)}" placeholder="Ex: Parada Café Graal" maxlength="120">
          <input type="number" class="stop-plan-min" data-idx="${idx}" value="${Number(st.minutes) || 20}" min="1" max="240" placeholder="Min">
          <button type="button" class="stop-remove-btn" data-action="remove-stop-row" data-idx="${idx}" title="Remover parada">✕</button>
        </div>
      `).join('') : '<p class="hint" style="margin:0 0 8px;">Nenhuma parada programada ainda.</p>'}
      <button type="button" class="button small outline" data-action="add-stop-row" style="width:100%;margin-top:4px;">+ Adicionar parada e tempo</button>
    </div>
  `;
}

function demoCard(t, i) {
  const companyName = t.company_name || 'Agência GuiaUp';
  const hasPhotos = Array.isArray(t.photos) && t.photos.length > 0;
  const datesText = t.date_return ? `${date(t.date)} até ${date(t.date_return)}` : date(t.date);
  const routeBadge = t.origin ? `${t.origin} → ${t.destination}` : t.destination;

  return `
    <article class="trip-card ${t.demo ? 'demo' : ''}">
      <div class="trip-cover tone${i % 3}">
        ${hasPhotos ? `<img src="${t.photos[0]}" class="trip-cover-real" alt="${e(t.title)}">` : ''}
        <span>📍 ${e(routeBadge)}</span>
        ${t.demo ? '<small class="preview-badge">Exemplo de viagem</small>' : ''}
      </div>
      <div class="card-body">
        <small style="color:var(--muted);font-weight:700;font-size:11px;">
          ${t.logo_data ? `<img src="${t.logo_data}" style="width:16px;height:16px;border-radius:4px;vertical-align:middle;margin-right:4px;">` : '🏢 '}${e(companyName)}
        </small>
        <h3 style="margin-top:5px;">${e(t.title)}</h3>
        <div class="card-meta">
          <span>📅 ${t.demo ? 'Próximas saídas' : datesText}</span>
          <span>💺 ${Math.max(0, t.capacity - t.registered)} vagas</span>
        </div>
        <p>${e((t.description || '').slice(0, 120))}</p>
        <div class="card-bottom">
          <div class="price">
            <small>Por pessoa</small>
            ${money(t.price)}
            ${t.installment_text ? `<span class="price-installments">${e(t.installment_text)}</span>` : ''}
          </div>
          ${t.demo ? '<span class="pill">Exemplo</span>' : button('join', 'Ver detalhes ↗', 'small', `data-id="${e(t.id)}"`)}
        </div>
      </div>
    </article>
  `;
}

function getFutureTrips() {
  return trips.filter(t => t.published && t.trip_status !== 'finished');
}

function home() {
  const available = getFutureTrips();
  const liveCount = ongoingTrips.length;
  stopLocalTracking();
  view = 'home';
  activeId = null;
  updateActiveTab('home');

  const isGuide = me.role === 'guide';
  const isGuest = me.role === 'guest';
  const ag = agencyContext;
  const agCleanPhone = ag?.phone ? ag.phone.replace(/\D/g, '') : '';
  const agWaPhone = agCleanPhone.length >= 10 ? (agCleanPhone.startsWith('55') ? agCleanPhone : '55' + agCleanPhone) : '';
  const agWaUrl = agWaPhone
    ? `https://api.whatsapp.com/send?phone=${agWaPhone}&text=${encodeURIComponent(`Olá! Vim pelo app exclusivo da ${ag.company_name} no GuiaUp.`)}`
    : '';

  app.innerHTML = `
    ${ag ? `
      <div class="agency-exclusive-bar">
        <div class="agency-exclusive-brand">
          ${ag.logo_data ? `<img src="${ag.logo_data}" class="company-logo-img" alt="Logo ${e(ag.company_name)}">` : `<div class="company-logo-fallback">${e((ag.company_name || 'A').slice(0, 2).toUpperCase())}</div>`}
          <div>
            <strong style="display:block;font-size:15px;">🏢 Ambiente Exclusivo · ${e(ag.company_name)}</strong>
            <small class="muted">Exibindo somente viagens e grupos de ${e(ag.name || ag.company_name)}</small>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${agWaUrl ? `<a href="${agWaUrl}" target="_blank" class="button btn-whatsapp small" style="text-decoration:none;">📲 WhatsApp da Agência</a>` : ''}
          ${button('exit-agency-mode', 'Ver GuiaUp geral', 'small outline')}
        </div>
      </div>
    ` : ''}

    <section class="hero-modern">
      <div class="hero-top">
        ${ag ? `
          <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;">
            ${ag.logo_data ? `<img src="${ag.logo_data}" class="agency-exclusive-logo" alt="${e(ag.company_name)}">` : ''}
            <div class="eyebrow no-bottom"><span class="dot"></span> App Exclusivo da Agência · GuiaUp</div>
          </div>
          <h1>${e(ag.company_name)}<br><em>Suas viagens em um só lugar.</em></h1>
          <p>Acompanhe apenas as futuras viagens, saídas ao vivo, paradas e o mapinha exclusivo dos grupos de <strong>${e(ag.company_name)}</strong>.</p>
        ` : `
          <div class="eyebrow"><span class="dot"></span> Aplicativo oficial GuiaUp · Google Play</div>
          <h1>Sua viagem conectada.<br><em>Do embarque ao retorno.</em></h1>
          <p>Escolha abaixo o que você precisa agora: explore futuras viagens à venda, acompanhe viagens acontecendo, conecte-se ao seu guia na Área do Viajante ou crie sua conta.</p>
        `}
      </div>

      <!-- 4 BOTÕES DE AÇÃO PRINCIPAIS (GRADE 2x2) -->
      <div class="action-hub-grid">
        <button class="action-tile tile-future" data-action="future-trips">
          <div class="action-tile-top">
            <span class="action-tile-icon">🗺️</span>
            <span class="action-tile-badge">${available.length} ${available.length === 1 ? 'disponível' : 'disponíveis'}</span>
          </div>
          <div class="action-tile-title">
            <span>Futuras viagens</span>
            <span class="action-tile-arrow">↗</span>
          </div>
          <p class="action-tile-desc">${ag ? `Próximas excursões abertas para venda de ${e(ag.company_name)} com fotos e parcelamento.` : 'Excursões abertas para venda com fotos reais, datas, vagas e parcelamento.'}</p>
        </button>

        <button class="action-tile tile-ongoing" data-action="ongoing-trips">
          <div class="action-tile-top">
            <span class="action-tile-icon">⏱️</span>
            <span class="action-tile-badge"><span class="live-dot"></span> ${liveCount > 0 ? `${liveCount} ao vivo` : 'Tempo real'}</span>
          </div>
          <div class="action-tile-title">
            <span>Viagens acontecendo</span>
            <span class="action-tile-arrow">↗</span>
          </div>
          <p class="action-tile-desc">Origem e destino, paradas, tempos e contagem com avisos sonoros e vibração.</p>
        </button>

        <button class="action-tile tile-traveler" data-action="traveler-area">
          <div class="action-tile-top">
            <span class="action-tile-icon">🧳</span>
            <span class="action-tile-badge">${isGuest ? 'Conectado ✓' : 'Viajante ↔ Guia'}</span>
          </div>
          <div class="action-tile-title">
            <span>Área do Viajante</span>
            <span class="action-tile-arrow">↗</span>
          </div>
          <p class="action-tile-desc">${isGuest ? 'Acesse sua viagem ativa, acompanhe o mapinha ao vivo e fale direto com o guia.' : 'Conecte-se ao guia pelo código da viagem, acompanhe o trajeto no mapinha e troque recados.'}</p>
        </button>

        ${ag && !isGuide && agWaUrl ? `
          <a class="action-tile tile-account" href="${agWaUrl}" target="_blank" rel="noopener" style="text-decoration:none;">
            <div class="action-tile-top">
              <span class="action-tile-icon">📲</span>
              <span class="action-tile-badge">Atendimento direto</span>
            </div>
            <div class="action-tile-title">
              <span>Falar com ${e(ag.name || 'o Guia')}</span>
              <span class="action-tile-arrow">↗</span>
            </div>
            <p class="action-tile-desc">Tire dúvidas sobre reservas, vagas e roteiros diretamente no WhatsApp da agência.</p>
          </a>
        ` : `
          <button class="action-tile tile-account" data-action="${isGuide ? 'guide' : 'register-guide'}">
            <div class="action-tile-top">
              <span class="action-tile-icon">${isGuide ? '🚌' : '✨'}</span>
              <span class="action-tile-badge">${isGuide ? 'Conectado' : 'Planos · 7d grátis'}</span>
            </div>
            <div class="action-tile-title">
              <span>${isGuide ? 'Painel do Guia' : 'Criar Conta'}</span>
              <span class="action-tile-arrow">↗</span>
            </div>
            <p class="action-tile-desc">${isGuide ? 'Acesse seus grupos, CRM de clientes, link exclusivo da agência e paradas ao vivo.' : 'Escolha seu plano para guias e agências, ganhe seu ambiente exclusivo e crie sua conta.'}</p>
          </button>
        `}
      </div>

      <div class="hero-footer-row">
        <div class="hero-note">
          <div class="avatar-stack"><i>7d</i><i>🔔</i><i>🚌</i></div>
          <span>Alertas sonoros e vibratórios sincronizados nos celulares dos participantes.</span>
        </div>
        ${!isNativeAndroidApp() ? `
          <a class="play-inline-cta" href="${PLAY_STORE_URL}" target="_blank" rel="noopener">
            <span>▶</span> Baixar app na Google Play Store ↗
          </a>
        ` : ''}
      </div>
    </section>

    <div class="strip">
      <span><b>🗺️</b> Origem e destino organizados</span>
      <span><b>⏱️</b> Paradas com contagem ao vivo</span>
      <span><b>📳</b> Alerta sonoro e vibração no celular</span>
      <span><b>✓</b> Confirmação de retorno ao ônibus</span>
    </div>

    <!-- Prévia de Futuras Viagens -->
    <section id="explore">
      <div class="section-top">
        <div>
          <div class="eyebrow no-bottom">Futuras viagens para venda</div>
          <h2>Próximas saídas disponíveis</h2>
          <p>Reserve sua vaga diretamente com a agência organizadora.</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="pill">${available.length} ${available.length === 1 ? 'viagem disponível' : 'viagens disponíveis'}</span>
          ${button('future-trips', 'Ver todas ↗', 'small outline')}
        </div>
      </div>
      <div class="grid">
        ${available.length ? available.slice(0, 6).map(demoCard).join('') : `
          <div class="empty">
            <h3>Nenhuma futura viagem publicada no momento.</h3>
            <p>Cadastre a sua conta de guia ou agência e publique a primeira excursão com fotos reais.</p>
            <div style="margin-top:16px;">
              ${button('register-guide', 'Criar Conta ↗', 'small')}
            </div>
          </div>
        `}
      </div>
    </section>
  `;
}

function renderFutureCards() {
  const q = (futureSearch || '').trim().toLowerCase();
  const list = getFutureTrips().filter(t => {
    if (!q) return true;
    return (t.title || '').toLowerCase().includes(q)
      || (t.destination || '').toLowerCase().includes(q)
      || (t.origin || '').toLowerCase().includes(q)
      || (t.company_name || '').toLowerCase().includes(q);
  });

  if (!list.length) {
    return `
      <div class="empty">
        <h3>${futureSearch ? `Nenhuma viagem encontrada para "${e(futureSearch)}".` : 'Nenhuma futura viagem disponível no momento.'}</h3>
        <p>Novas excursões e pacotes são publicados regularmente pelas agências parceiras.</p>
        <div style="margin-top:16px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          ${futureSearch ? button('clear-future-search', 'Limpar busca', 'small outline') : ''}
          ${button('register-guide', 'Criar Conta e Publicar Viagem ↗', 'small')}
        </div>
      </div>
    `;
  }
  return list.map(demoCard).join('');
}

async function futureTripsView() {
  view = 'future';
  activeId = null;
  updateActiveTab('future');
  await loadTrips();

  app.innerHTML = `
    <div style="margin-bottom:14px;">
      ${button('home', '← Voltar ao Início', 'small outline')}
    </div>

    <section class="view-hero">
      <div>
        <div class="eyebrow no-bottom">Vitrine de Vendas</div>
        <h1>🗺️ Futuras viagens</h1>
        <p class="muted">Confira os roteiros abertos para reserva, compare datas, valores à vista ou parcelados e garanta sua vaga.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${button('ongoing-trips', '⏱️ Ver viagens acontecendo', 'small outline')}
        ${button(me.role === 'guide' ? 'guide' : 'register-guide', me.role === 'guide' ? 'Publicar viagem ↗' : 'Criar Conta ↗', 'small')}
      </div>
    </section>

    <input type="text" id="future-search-input" class="client-search-box" placeholder="🔍 Buscar por destino, origem, título ou agência..." value="${e(futureSearch)}">

    <div class="grid" id="future-trips-grid">
      ${renderFutureCards()}
    </div>
  `;
}

function renderOngoingCard(t) {
  const stop = t.active_stop;
  const stopsPlan = Array.isArray(t.stops_plan) ? t.stops_plan : [];
  const hasStop = Boolean(stop && !stop.cancelled);
  const isMyTrip = me.role === 'guest' && me.participant?.trip_id === t.id;
  const isMyGuideTrip = me.role === 'guide';

  const originText = t.origin || t.meeting || 'Ponto de embarque';
  const datesText = t.date_return ? `${date(t.date)} até ${date(t.date_return)}` : date(t.date);

  return `
    <article class="ongoing-card ${hasStop ? 'has-active-stop' : ''}" data-ongoing-id="${e(t.id)}">
      <div class="ongoing-card-head">
        <div>
          <small style="color:var(--muted);font-weight:700;font-size:11px;">
            ${t.logo_data ? `<img src="${t.logo_data}" style="width:16px;height:16px;border-radius:4px;vertical-align:middle;margin-right:4px;">` : '🏢 '}${e(t.company_name || 'Agência GuiaUp')}
          </small>
          <h3 style="margin:4px 0 2px;">${e(t.title)}</h3>
          <small class="muted">📅 ${datesText} · 👥 ${t.registered} participantes</small>
        </div>
        <span class="pill ${hasStop ? 'amber' : 'live'}">
          <span class="live-dot"></span> ${hasStop ? 'Parada ativa' : 'Acontecendo'}
        </span>
      </div>

      <!-- Origem e Destino -->
      <div class="ongoing-route-box">
        <div class="route-point">
          <small>Origem / Embarque</small>
          <strong>${e(originText)}</strong>
        </div>
        <div class="route-connector" aria-hidden="true">━━🚌━━▶</div>
        <div class="route-point dest">
          <small>Destino</small>
          <strong>${e(t.destination)}</strong>
        </div>
      </div>

      <!-- Contagem regressiva em tempo real -->
      ${hasStop ? `
        <div class="ongoing-timer-box live-countdown" data-stop-id="${e(stop.id)}" data-ends-at="${Number(stop.ends_at)}" data-duration="${Number(stop.duration)}">
          <div class="ongoing-timer-label">⏱️ ${e(stop.label)}</div>
          <div class="ongoing-timer-digits">--:--</div>
          <div class="ongoing-progress"><span style="width:100%"></span></div>
          <p class="ongoing-timer-note">Sincronizado em tempo real · Aviso sonoro e vibração ativos</p>
        </div>
      ` : `
        <div class="ongoing-timer-box idle">
          <div class="ongoing-timer-label">🚌 Em deslocamento</div>
          <div class="ongoing-timer-digits" style="font-size:28px;letter-spacing:-0.5px;">Aguardando próxima parada</div>
          <p class="ongoing-timer-note">Assim que o guia iniciar uma parada, a contagem e os alertas sonoros/vibratórios começam automaticamente.</p>
        </div>
      `}

      <!-- Paradas e Tempos -->
      <div class="stops-timeline">
        <h4>📍 Paradas e Tempos Programados</h4>
        ${stopsPlan.length ? `
          <div class="stop-chip-list">
            ${stopsPlan.map((st, idx) => `
              <div class="stop-chip">
                <div class="stop-chip-left">
                  <span class="stop-num">${idx + 1}</span>
                  <strong>${e(st.label)}</strong>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <span class="stop-time-pill">⏱ ${Number(st.minutes)} min</span>
                  ${isMyGuideTrip ? `<button class="button small" style="padding:5px 10px;font-size:11px;" data-action="quick-start-stop" data-trip-id="${e(t.id)}" data-label="${e(st.label)}" data-minutes="${Number(st.minutes)}">▶ Iniciar</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        ` : `
          <p class="hint" style="margin:0;">As paradas serão disparadas pelo guia durante o trajeto.</p>
        `}
      </div>

      <div class="ongoing-card-foot">
        <small class="muted">🚩 ${e(t.meeting)}</small>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${isMyTrip ? button('traveler', '🟢 Abrir Minha Viagem ↗', 'small btn-whatsapp') : ''}
          ${isMyGuideTrip ? button('manage', '🚌 Painel do Ônibus ↗', 'small', `data-id="${e(t.id)}"`) : ''}
          ${!isMyTrip && !isMyGuideTrip && t.published ? button('join', 'Participar / Acompanhar ↗', 'small', `data-id="${e(t.id)}"`) : ''}
        </div>
      </div>
    </article>
  `;
}

async function loadOngoingTrips() {
  try {
    const q = agencyContext?.slug && view !== 'guide' ? `?agency=${encodeURIComponent(agencyContext.slug)}` : '';
    const res = await api('/trips/ongoing' + q);
    ongoingTrips = res.trips || [];
    if (res.serverTime) offset = res.serverTime - Date.now();
  } catch {
    ongoingTrips = [];
  }
}

async function ongoingTripsView() {
  view = 'ongoing';
  activeId = null;
  updateActiveTab('ongoing');
  await loadOngoingTrips();

  app.innerHTML = `
    <div style="margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
      ${button('home', '← Voltar ao Início', 'small outline')}
      ${button('sound', sound ? '🔔 Som e Vibração Ativados ✓' : '🔔 Ativar Som e Vibração', sound ? 'small light' : 'small amber', 'id="sound-button"')}
    </div>

    <section class="view-hero live-hero">
      <div>
        <div class="eyebrow no-bottom"><span class="live-dot"></span> Monitoramento em Tempo Real</div>
        <h1>⏱️ Viagens acontecendo</h1>
        <p>Acompanhe Origem e Destino, paradas programadas, tempos e contagem regressiva sincronizada com alertas sonoros e vibração nos celulares dos participantes.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${button('future-trips', '🗺️ Futuras viagens', 'small light')}
        ${button(me.role === 'guide' ? 'guide' : 'register-guide', me.role === 'guide' ? 'Painel do Guia ↗' : 'Criar Conta ↗', 'small outline')}
      </div>
    </section>

    <div id="ongoing-container" class="ongoing-grid">
      ${ongoingTrips.length ? ongoingTrips.map(renderOngoingCard).join('') : `
        <div class="empty">
          <h3>Nenhuma viagem acontecendo ao vivo neste momento.</h3>
          <p>Quando um guia iniciar uma excursão ou uma parada técnica, ela aparece aqui com <strong>Origem → Destino</strong>, <strong>lista de paradas e tempos</strong> e <strong>contagem regressiva com aviso sonoro e vibração</strong>.</p>
          <div style="margin-top:18px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            ${button('future-trips', '🗺️ Ver Futuras Viagens', 'small outline')}
            ${button(me.role === 'guide' ? 'guide' : 'register-guide', me.role === 'guide' ? 'Iniciar Viagem no Painel ↗' : 'Criar Conta de Guia ↗', 'small')}
          </div>
        </div>
      `}
    </div>
  `;

  tickOngoingCards();
}

function tickOngoingCards() {
  if (view !== 'ongoing') return;
  document.querySelectorAll('.live-countdown').forEach(box => {
    const endsAt = Number(box.dataset.endsAt);
    const duration = Math.max(1, Number(box.dataset.duration));
    const stopId = box.dataset.stopId;
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now() - offset) / 1000));
    const mm = String(Math.floor(remaining / 60)).padStart(2, '0');
    const ss = String(remaining % 60).padStart(2, '0');

    const digits = box.querySelector('.ongoing-timer-digits');
    const bar = box.querySelector('.ongoing-progress span');
    const note = box.querySelector('.ongoing-timer-note');

    if (digits) digits.textContent = `${mm}:${ss}`;
    if (bar) bar.style.width = Math.min(100, (remaining / duration) * 100) + '%';
    box.classList.toggle('expired', remaining === 0);
    if (note) {
      note.textContent = remaining > 0
        ? 'Contagem sincronizada · Alerta sonoro e vibração aos 5 min, 1 min e ao zerar'
        : '🔔 TEMPO ESGOTADO! Retorne imediatamente ao ônibus.';
    }

    checkStopMilestones(stopId, remaining, duration);
  });
}

async function refreshMe() {
  me = await api('/me');
  offset = me.serverTime - Date.now();
  document.querySelector('#my-trip').hidden = me.role !== 'guest';

  const guideBtn = document.querySelector('#guide-button');
  const mobileAccBtn = document.querySelector('#mobile-account-tab');
  const mobileAccLabel = document.querySelector('#mobile-account-label');

  if (me.role === 'guide') {
    guideBtn.textContent = 'Painel do guia ↗';
    guideBtn.dataset.action = 'guide';
    if (mobileAccBtn) mobileAccBtn.dataset.action = 'guide';
    if (mobileAccLabel) mobileAccLabel.textContent = 'Painel';
  } else if (me.role === 'guest') {
    guideBtn.textContent = 'Criar Conta ↗';
    guideBtn.dataset.action = 'register-guide';
    if (mobileAccBtn) mobileAccBtn.dataset.action = 'traveler';
    if (mobileAccLabel) mobileAccLabel.textContent = 'Viagem';
  } else {
    guideBtn.textContent = 'Criar Conta ↗';
    guideBtn.dataset.action = 'register-guide';
    if (mobileAccBtn) mobileAccBtn.dataset.action = 'register-guide';
    if (mobileAccLabel) mobileAccLabel.textContent = 'Conta';
  }
}

async function loadTrips() {
  const q = agencyContext?.slug && view !== 'guide' ? `?agency=${encodeURIComponent(agencyContext.slug)}` : '';
  trips = await api('/trips' + q);
}

async function loadAgencyBySlug(slug) {
  try {
    const res = await api('/agency/' + encodeURIComponent(slug));
    agencyContext = res.agency;
    trips = res.trips || [];
    ongoingTrips = res.ongoing || [];
    if (res.serverTime) offset = res.serverTime - Date.now();
    return true;
  } catch {
    agencyContext = null;
    return false;
  }
}

function createAccountView(tab = 'register', step = 1) {
  close();
  view = 'account';
  activeId = null;
  signupStep = step;
  updateActiveTab('account');

  const plan = PLANS[selectedPlan] || PLANS.monthly;

  app.innerHTML = `
    <div style="margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
      ${button('home', '← Voltar ao Início', 'small outline')}
      <div class="account-mode-switch">
        <button class="tab-btn ${tab === 'register' ? 'active' : ''}" data-action="tab-register">✨ Criar Conta</button>
        <button class="tab-btn ${tab === 'login' ? 'active' : ''}" data-action="tab-login">🔑 Já tenho conta (Entrar)</button>
      </div>
    </div>

    ${tab === 'register' ? `
      <section class="view-hero live-hero" style="margin-bottom:22px;">
        <div>
          <div class="eyebrow no-bottom">Planos para Guias e Agências</div>
          <h1>${step === 1 ? 'Escolha seu plano para começar' : 'Finalize na Google Play e crie sua conta'}</h1>
          <p>${step === 1
            ? 'Selecione o plano ideal para sua operação. A cobrança e a assinatura serão gerenciadas diretamente pela sua conta Google Play.'
            : 'Confira o plano escolhido, confirme o pagamento via Google Play e preencha os dados da sua agência ou guia.'}</p>
        </div>
        <div class="signup-stepper">
          <div class="stepper-item ${step === 1 ? 'active' : 'done'}">
            <span>1</span> Escolher Plano
          </div>
          <div class="stepper-line"></div>
          <div class="stepper-item ${step === 2 ? 'active' : ''}">
            <span>2</span> Google Play & Conta
          </div>
        </div>
      </section>

      ${step === 1 ? `
        <div class="pricing-cards" style="max-width:960px;">
          <div class="pricing-card featured">
            <span class="pricing-badge">${PLANS.monthly.badge}</span>
            <h3>${PLANS.monthly.name}</h3>
            <p class="muted">Ideal para guias autônomos e agências de turismo em expansão.</p>
            <div class="pricing-price">${PLANS.monthly.priceLabel} <span>${PLANS.monthly.period}</span></div>
            <small style="color:var(--muted)">${PLANS.monthly.subtitle}</small>
            <ul class="pricing-features">
              <li><b>✓</b> <strong>Nome e Logo da sua empresa</strong> nas telas dos passageiros</li>
              <li><b>✓</b> <strong>Futuras viagens</strong> com até 3 fotos reais e parcelamento</li>
              <li><b>✓</b> <strong>Viagens acontecendo</strong> com Origem, Destino e paradas</li>
              <li><b>✓</b> <strong>Contagem sincronizada</strong> com alerta sonoro e vibração</li>
              <li><b>✓</b> <strong>Confirmação de retorno</strong> (quem já voltou ao ônibus)</li>
              <li><b>✓</b> <strong>Carteira de Clientes (CRM)</strong> integrada</li>
            </ul>
            ${button('select-plan', 'Escolher Plano Mensal e Continuar ↗', '', 'data-plan="monthly"')}
          </div>

          <div class="pricing-card">
            <span class="pill" style="align-self:flex-start;margin-bottom:12px;">${PLANS.annual.badge}</span>
            <h3>${PLANS.annual.name}</h3>
            <p class="muted">Para empresas que realizam excursões o ano inteiro.</p>
            <div class="pricing-price">${PLANS.annual.priceLabel} <span>${PLANS.annual.period}</span></div>
            <small style="color:var(--muted)">${PLANS.annual.subtitle}</small>
            <ul class="pricing-features">
              <li><b>✓</b> Todos os recursos do Plano Guia Pro</li>
              <li><b>✓</b> Suporte prioritário via WhatsApp</li>
              <li><b>✓</b> Economia de mais de R$ 120 por ano</li>
              <li><b>✓</b> Acesso antecipado a novas funções</li>
              <li><b>✓</b> Assinatura gerenciada pela Google Play Store</li>
            </ul>
            ${button('select-plan', 'Escolher Plano Anual e Continuar ↗', 'outline', 'data-plan="annual"')}
          </div>
        </div>

        <div class="gplay-trust-note">
          <span>▶</span>
          <div>
            <strong>Pagamento seguro via Google Play Store</strong>
            <small>Assinatura processada e renovada pela loja oficial do Google, com cancelamento fácil a qualquer momento.</small>
          </div>
        </div>
      ` : `
        <div class="signup-checkout-grid">
          <aside class="panel checkout-summary-panel">
            <div class="panel-title" style="margin-bottom:14px;">
              <h3>Resumo da Assinatura</h3>
              <button type="button" class="button small outline" data-action="back-to-plans">Trocar plano</button>
            </div>

            <div class="selected-plan-box">
              <span class="pill" style="background:var(--lime);color:var(--ink);margin-bottom:8px;">${e(plan.badge)}</span>
              <h3 style="margin:0 0 4px;">${e(plan.name)}</h3>
              <div class="pricing-price" style="margin:8px 0 4px;">${e(plan.priceLabel)} <span>${e(plan.period)}</span></div>
              <p class="hint" style="margin:0;">${e(plan.subtitle)}</p>
            </div>

            <div class="gplay-checkout-card">
              <div class="gplay-checkout-head">
                <span class="gplay-icon">▶</span>
                <div>
                  <strong>Google Play Billing</strong>
                  <small>Pagamento via loja do Google</small>
                </div>
              </div>
              <p class="hint" style="margin:10px 0 0;">
                O faturamento oficial será conectado diretamente à assinatura cadastrada na sua conta da <strong>Google Play Console</strong> (SKU: <code>${e(plan.sku)}</code>).
              </p>
              <div class="gplay-status-pill">✓ Pré-configurado · Pronto para ativar na loja</div>
            </div>
          </aside>

          <section class="panel">
            <div class="eyebrow no-bottom">Passo 2 de 2</div>
            <h2 style="margin-top:4px;">Dados da sua Conta</h2>
            <p class="muted" style="margin-top:0;">Preencha os dados da sua agência ou perfil de guia para ativar sua conta agora.</p>

            <form id="register-form">
              <input type="hidden" name="planType" value="${e(plan.id)}">

              <label for="reg-company">Nome da Empresa / Agência</label>
              <input id="reg-company" name="companyName" placeholder="Ex: Trilhas & Rumos Ecoturismo" maxlength="100" required>

              <label for="reg-name">Nome do Responsável / Guia</label>
              <input id="reg-name" name="name" placeholder="Ex: Carlos Oliveira" maxlength="100" required>

              <div class="form-row">
                <div>
                  <label for="reg-email">E-mail de acesso</label>
                  <input id="reg-email" name="email" type="email" placeholder="seu@email.com" maxlength="120" required>
                </div>
                <div>
                  <label for="reg-phone">WhatsApp / Telefone</label>
                  <input id="reg-phone" name="phone" type="tel" placeholder="(11) 99999-9999" maxlength="30">
                </div>
              </div>

              <label for="reg-password">Crie uma senha (mínimo 8 dígitos)</label>
              <input id="reg-password" name="password" type="password" minlength="8" maxlength="128" placeholder="••••••••" required>

              ${renderLogoPicker()}

              ${button('submit', `▶ Pagar via Google Play (${plan.priceLabel}) e Criar Conta ↗`)}
            </form>
          </section>
        </div>
      `}
    ` : `
      <section class="panel" style="max-width:480px;margin:18px auto;">
        <div class="eyebrow no-bottom">Acesso do Guia</div>
        <h2 style="margin-top:4px;">Entrar no Painel</h2>
        <p class="muted" style="margin-top:0;">Acesse suas futuras viagens, viagens acontecendo e carteira de clientes.</p>
        <form id="login-form">
          <label for="login-email">E-mail</label>
          <input id="login-email" name="email" type="email" placeholder="seu@email.com" required>

          <label for="login-password">Senha</label>
          <input id="login-password" name="password" type="password" placeholder="••••••••" required>

          ${button('submit', 'Entrar no painel ↗')}
        </form>
        <p class="hint" style="text-align:center;margin-top:16px;">
          Ainda não tem conta? <button type="button" class="logo-clear-btn" style="color:var(--green);font-weight:700;font-size:12px;" data-action="tab-register">Ver planos e criar conta</button>
        </p>
      </section>
    `}
  `;

  if (tab === 'register' && step === 2) {
    setupLogoEvents();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function authModal(tab = 'register') {
  createAccountView(tab, 1);
}

function setupLogoEvents() {
  const fileInput = document.querySelector('#logo-file-input');
  if (fileInput) {
    fileInput.addEventListener('change', ev => {
      const file = ev.target.files[0];
      if (file) {
        processImage(file, 300, 0.9, compressedBase64 => {
          tempLogo = compressedBase64;
          const container = document.querySelector('#logo-picker-content');
          if (container) {
            container.innerHTML = `
              <img src="${tempLogo}" class="logo-preview-thumb" alt="Prévia da logo">
              <span class="logo-picker-text">Logo carregada com sucesso!</span>
              <span class="logo-picker-sub">Toque para escolher outra se desejar</span>
              <button type="button" class="logo-clear-btn" data-action="clear-logo">Remover logo</button>
            `;
          }
        });
      }
    });
  }
}

function companyProfileModal() {
  const g = me.guide || {};
  tempLogo = g.logo_data || '';
  open(`
    <h2>Dados da Empresa & Marca</h2>
    <p class="muted">Esses dados e a logo aparecem nos links e telas que os passageiros acessam.</p>
    <form id="company-profile-form">
      <label for="edit-company">Nome da Empresa / Agência</label>
      <input id="edit-company" name="companyName" value="${e(g.company_name || '')}" maxlength="100" required>

      <label for="edit-name">Nome do Responsável / Guia</label>
      <input id="edit-name" name="name" value="${e(g.name || '')}" maxlength="100" required>

      <label for="edit-phone">Telefone / WhatsApp</label>
      <input id="edit-phone" name="phone" value="${e(g.phone || '')}" maxlength="30">

      ${renderLogoPicker(tempLogo)}

      ${button('submit', 'Salvar Alterações ↗')}
    </form>
  `);
  setupLogoEvents();
}

function subscribeModal() {
  open(`
    <h2>Ativar Plano Guia Pro</h2>
    <p class="muted">Libere viagens ilimitadas e a marca da sua empresa nos celulares de todo o grupo.</p>
    <div class="pricing-card featured" style="margin:20px 0;">
      <span class="pricing-badge">Acesso Completo</span>
      <h3>Assinatura Guia Pro</h3>
      <div class="pricing-price">R$ 39,90 <span>/ mês</span></div>
      <p style="font-size:13px;color:var(--muted);">Cobrança mensal automática no cartão ou Pix recorrente.</p>
      <ul class="pricing-features">
        <li><b>✓</b> Sua Logo e Nome da Agência em todas as viagens</li>
        <li><b>✓</b> Até 3 fotos reais do destino e valores parcelados</li>
        <li><b>✓</b> Viagens e participantes ilimitados</li>
        <li><b>✓</b> Cronômetro com alerta sonoro e vibração</li>
      </ul>
      ${button('confirm-subscribe', 'Confirmar e Ativar Plano Pro (R$ 39,90) ↗')}
    </div>
  `);
}

async function guide() {
  if (me.role !== 'guide') {
    authModal('register');
    return;
  }
  view = 'guide';
  activeId = null;
  updateActiveTab('account');
  await loadTrips();
  await loadClients();
  const g = me.guide || {};
  const isTrial = g.subscription_status === 'trial';
  const isActive = g.subscription_status === 'active';
  const daysLeft = g.trial_days_left ?? 0;

  const groupTrips = trips.filter(t => t.trip_type === 'group' || t.trip_status === 'ongoing' || (!t.trip_type && !t.published) || (!t.trip_type && t.registered > 0));
  const showcaseTrips = trips.filter(t => t.trip_type === 'showcase' || t.published === 1);

  app.innerHTML = `
    <div class="guide-profile-badge">
      ${g.logo_data ? `<img src="${g.logo_data}" class="company-logo-img" alt="Logo">` : `<div class="company-logo-fallback">${e((g.company_name || 'G').slice(0, 2).toUpperCase())}</div>`}
      <div class="company-badge-info">
        <strong>${e(g.company_name || 'Sua Agência')}</strong>
        <small>Responsável: ${e(g.name || 'Guia')} · ${g.phone ? e(g.phone) : 'Sem telefone'}</small>
      </div>
      <div>
        ${isTrial ? `<span class="subscription-pill trial">⏰ Teste Grátis: ${daysLeft} ${daysLeft === 1 ? 'dia' : 'dias'} restantes</span>` : ''}
        ${isActive ? `<span class="subscription-pill active">✓ Plano Pro Ativo</span>` : ''}
        ${!isTrial && !isActive ? `<span class="subscription-pill expired">⚠ Teste Expirado</span>` : ''}
      </div>
    </div>

    ${g.slug ? `
      <div class="agency-link-card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
          <div>
            <h3>🏢 Link Exclusivo da Sua Agência (Só as suas viagens!)</h3>
            <p class="hint" style="margin:0;">Envie este link no Instagram, WhatsApp ou para seus clientes — eles verão <strong>apenas a sua marca e as suas viagens</strong>, sem concorrentes.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${button('copy-agency-link', '📋 Copiar Link', 'small outline', `data-url="${e(location.origin + '/?agencia=' + g.slug)}"`)}
            ${button('share-agency-wa', '📲 WhatsApp', 'small btn-whatsapp', `data-url="${e(location.origin + '/?agencia=' + g.slug)}"`)}
            ${button('preview-agency', '👁️ Ver Meu App Exclusivo ↗', 'small', `data-slug="${e(g.slug)}"`)}
          </div>
        </div>
        <div class="link-box" style="margin:10px 0 0;">
          <input aria-label="Link exclusivo da agência" id="agency-exclusive-url" readonly value="${e(location.origin + '/?agencia=' + g.slug)}">
        </div>
      </div>
    ` : ''}

    <div class="page-heading">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <div>
          <div class="eyebrow no-bottom">Painel do Guia</div>
          <h1>Central de Operações & Vendas</h1>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${button('company-profile', '⚙️ Dados da Empresa & Logo', 'small outline')}
          ${!isActive ? button('subscribe', '⭐ Assinar Plano Pro', 'small light') : ''}
        </div>
      </div>
    </div>

    <div class="guide-action-hub">
      <div class="guide-hub-card hub-sold">
        <div class="hub-card-header">
          <div class="hub-icon">⏱️</div>
          <div class="hub-card-body">
            <span class="hub-badge">Viagem Acontecendo / Operação</span>
            <h3>Cadastrar Viagem em Operação</h3>
            <p>Defina Origem e Destino, paradas e tempos, adicione passageiros e dispare contagens com som e vibração nos celulares do grupo.</p>
          </div>
        </div>
        <div class="hub-card-footer">
          <small style="color:#d5e5db;">Origem → Destino · Paradas · Som & Vibração</small>
          ${button('new-sold-trip', '+ Nova Viagem em Operação', 'light small')}
        </div>
      </div>

      <div class="guide-hub-card hub-showcase">
        <div class="hub-card-header">
          <div class="hub-icon">🗺️</div>
          <div class="hub-card-body">
            <span class="hub-badge">Futuras Viagens · Vitrine</span>
            <h3>Publicar Futura Viagem para Venda</h3>
            <p>Divulgue suas próximas excursões com fotos reais, origem e destino, datas, valores e parcelamento na aba Futuras Viagens.</p>
          </div>
        </div>
        <div class="hub-card-footer">
          <small style="color:var(--muted);">Fotos reais · Parcelamento · Visível no app</small>
          ${button('new-showcase-trip', '+ Publicar para Venda', 'small')}
        </div>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><b>${groupTrips.length}</b><span>Viagens em Operação</span></div>
      <div class="stat"><b>${showcaseTrips.length}</b><span>Futuras Viagens</span></div>
      <div class="stat"><b>${clients.length}</b><span>Carteira de Clientes</span></div>
    </div>

    <div class="guide-tabs">
      <button class="guide-tab-btn ${guideTab === 'groups' ? 'active' : ''}" data-action="tab-guide-groups">
        ⏱️ Viagens em Operação <span class="guide-tab-badge">${groupTrips.length}</span>
      </button>
      <button class="guide-tab-btn ${guideTab === 'showcase' ? 'active' : ''}" data-action="tab-guide-showcase">
        🗺️ Futuras Viagens (Vendas) <span class="guide-tab-badge">${showcaseTrips.length}</span>
      </button>
      <button class="guide-tab-btn ${guideTab === 'clients' ? 'active' : ''}" data-action="tab-guide-clients">
        👥 Carteira de Clientes <span class="guide-tab-badge">${clients.length}</span>
      </button>
      <div style="margin-left:auto;">
        ${button('logout', 'Sair da conta', 'small outline')}
      </div>
    </div>

    ${guideTab === 'groups' ? `
      ${groupTrips.length ? groupTrips.map(t => {
    const datesText = t.date_return ? `${date(t.date)} até ${date(t.date_return)}` : date(t.date);
    const isLive = t.trip_status === 'ongoing';
    const routeLabel = t.origin ? `${t.origin} → ${t.destination}` : t.destination;
    const stopsCount = Array.isArray(t.stops_plan) ? t.stops_plan.length : 0;
    return `
          <article class="guide-trip">
            <div style="flex:1;">
              <span class="pill ${isLive ? 'live' : ''}">${isLive ? '<span class="live-dot"></span> Acontecendo agora' : '🚌 Grupo / Operação'}</span>
              <span class="pill" style="margin-left:4px;">👥 ${t.registered}/${t.capacity} passageiros</span>
              ${stopsCount ? `<span class="pill" style="margin-left:4px;">⏱ ${stopsCount} ${stopsCount === 1 ? 'parada' : 'paradas'}</span>` : ''}
              <h3 class="spaced-title">${e(t.title)}</h3>
              <p>📍 ${e(routeLabel)} · 📅 ${datesText} · 🚩 ${e(t.meeting)}</p>
            </div>
            <div class="guide-trip-actions">
              ${button('toggle-live-status', isLive ? '⏹ Pausar Ao Vivo' : '🔴 Marcar Acontecendo', 'small outline', `data-id="${t.id}" data-next="${isLive ? 'upcoming' : 'ongoing'}"`)}
              ${button('share-group-wa', '📲 WhatsApp', 'small btn-whatsapp', `data-id="${t.id}" data-title="${e(t.title)}"`)}
              ${button('manage', '🚌 Painel do Ônibus ↗', 'small', `data-id="${t.id}"`)}
              ${button('edit-trip', 'Editar', 'small outline', `data-id="${t.id}" data-type="group"`)}
            </div>
          </article>
        `;
  }).join('') : `
        <div class="empty">
          <h3>Nenhuma viagem em operação no momento.</h3>
          <p>Cadastre uma viagem com Origem, Destino e paradas para gerenciar o embarque, a chamada e a contagem regressiva no celular dos passageiros.</p>
          <div style="margin-top:14px;">
            ${button('new-sold-trip', '+ Cadastrar Viagem em Operação', 'small')}
          </div>
        </div>
      `}
    ` : (guideTab === 'showcase' ? `
      ${showcaseTrips.length ? showcaseTrips.map(t => {
    const datesText = t.date_return ? `${date(t.date)} até ${date(t.date_return)}` : date(t.date);
    const photoCount = Array.isArray(t.photos) ? t.photos.length : 0;
    const routeLabel = t.origin ? `${t.origin} → ${t.destination}` : t.destination;
    return `
          <article class="guide-trip">
            <div style="flex:1;">
              <span class="pill" style="background:#eef6e8;color:#2b6630;">${t.published ? '🟢 Ativa em Futuras Viagens' : '⏸️ Pausada'}</span>
              ${photoCount > 0 ? `<span class="pill" style="margin-left:4px;">📷 ${photoCount} ${photoCount === 1 ? 'foto' : 'fotos'}</span>` : ''}
              <h3 class="spaced-title">${e(t.title)}</h3>
              <p>📍 ${e(routeLabel)} · 📅 ${datesText} · 💰 ${money(t.price)} ${t.installment_text ? `(${e(t.installment_text)})` : ''} · ${t.registered}/${t.capacity} vagas</p>
            </div>
            <div class="guide-trip-actions">
              ${button('edit-trip', 'Editar & Fotos', 'small outline', `data-id="${t.id}" data-type="showcase"`)}
              ${button('manage', 'Painel do Ônibus ↗', 'small', `data-id="${t.id}"`)}
            </div>
          </article>
        `;
  }).join('') : `
        <div class="empty">
          <h3>Sua vitrine de futuras viagens está vazia.</h3>
          <p>Publique suas próximas excursões com fotos reais, datas e parcelamento para vender pelo aplicativo.</p>
          <div style="margin-top:14px;">
            ${button('new-showcase-trip', '+ Publicar Futura Viagem', 'small')}
          </div>
        </div>
      `}
    ` : renderClientsList())}
  `;
}

function renderClientsCards() {
  const q = (clientSearch || '').trim().toLowerCase();
  const filtered = clients.filter(c => {
    if (!q) return true;
    return (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q) || (c.notes || '').toLowerCase().includes(q);
  });

  if (!filtered.length) {
    if (clients.length === 0) {
      return `
        <div class="empty">
          <h3>Sua carteira de clientes está vazia.</h3>
          <p>Todos os passageiros cadastrados nas suas viagens são salvos aqui automaticamente.</p>
          <div style="margin-top:14px;">
            ${button('new-client', '+ Cadastrar Primeiro Cliente', 'small')}
          </div>
        </div>
      `;
    }
    return `<div class="empty"><p>Nenhum cliente encontrado para "<b>${e(clientSearch)}</b>".</p></div>`;
  }

  return filtered.map(c => {
    const initials = (c.name || 'C').split(' ').map(n => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
    const cleanPhone = (c.phone || '').replace(/\D/g, '');
    const phoneParam = cleanPhone.length >= 10 ? (cleanPhone.startsWith('55') ? cleanPhone : '55' + cleanPhone) : '';
    const company = me.guide?.company_name || 'Nossa Agência';
    const waMsg = `Olá, *${c.name}*! Tudo bem? Aqui é da *${company}*. Temos novidades sobre nossas próximas excursões! 🚌✨`;
    const waUrl = phoneParam
      ? `https://api.whatsapp.com/send?phone=${phoneParam}&text=${encodeURIComponent(waMsg)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(waMsg)}`;

    return `
      <div class="client-card">
        <div class="client-avatar">${e(initials)}</div>
        <div class="client-info">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:15px;">${e(c.name)}</strong>
            ${c.trips_count > 1
        ? `<span class="client-loyalty-badge frequent">⭐ Cliente Fiel (${c.trips_count} viagens)</span>`
        : (c.trips_count === 1 ? `<span class="client-loyalty-badge newcomer">🌱 1 viagem realizada</span>` : `<span class="client-loyalty-badge">Cadastrado</span>`)}
          </div>
          <div class="client-meta">
            ${c.phone ? `<span>📞 ${e(c.phone)}</span>` : '<span style="color:var(--muted);">Sem telefone</span>'}
            ${c.notes ? `<p style="margin:4px 0 0;font-size:12px;color:var(--muted);white-space:pre-wrap;">📝 ${e(c.notes)}</p>` : ''}
          </div>
        </div>
        <div class="client-actions">
          <a href="${waUrl}" target="_blank" class="button btn-whatsapp small" style="text-decoration:none;">💬 WhatsApp ↗</a>
          ${button('edit-client', '✏️ Editar', 'small outline', `data-id="${c.id}"`)}
          ${button('delete-client', '🗑️', 'small outline', `data-id="${c.id}" data-name="${e(c.name)}" title="Excluir cliente"`)}
        </div>
      </div>
    `;
  }).join('');
}

function renderClientsList() {
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
      <div>
        <h3 style="margin:0;">Sua Base de Clientes Cadastrados</h3>
        <p class="hint" style="margin:2px 0 0;">Contatos salvos automaticamente das suas viagens ou cadastrados por você.</p>
      </div>
      <div>${button('new-client', '+ Novo Cliente', 'light small')}</div>
    </div>
    <input type="text" id="client-search-input" class="client-search-box" placeholder="🔍 Buscar cliente por nome ou telefone..." value="${e(clientSearch)}">
    <div id="clients-container">${renderClientsCards()}</div>
  `;
}

function clientModal(c = {}) {
  const isEdit = Boolean(c.id);
  open(`
    <div class="eyebrow">${isEdit ? 'Editar Dados' : 'Novo Contato'}</div>
    <h2>${isEdit ? 'Editar Cliente' : 'Cadastrar Novo Cliente'}</h2>
    <form id="client-form" data-id="${e(c.id || '')}">
      <label for="client_name">Nome Completo</label>
      <input id="client_name" name="name" value="${e(c.name || '')}" placeholder="Ex: Maria das Graças Silva" maxlength="100" required>

      <label for="client_phone">WhatsApp / Telefone</label>
      <input id="client_phone" name="phone" type="tel" value="${e(c.phone || '')}" placeholder="Ex: (11) 98765-4321" maxlength="30">

      <label for="client_notes">Observações / Preferências (Opcional)</label>
      <textarea id="client_notes" name="notes" placeholder="Ex: Poltrona preferida na frente, restrições alimentares..." maxlength="500">${e(c.notes || '')}</textarea>

      ${button('submit', isEdit ? 'Salvar Alterações ↗' : 'Salvar na Carteira ↗')}
    </form>
  `);
}

function modalPullClients(tripId) {
  const existingNames = new Set(participants.map(p => (p.name || '').trim().toLowerCase()));
  const existingPhones = new Set(participants.map(p => (p.phone || '').trim()).filter(Boolean));

  if (!clients.length) {
    open(`
      <h2>👥 Puxar da Carteira</h2>
      <p>Você ainda não tem clientes cadastrados na carteira.</p>
      <div style="margin-top:16px;">${button('new-client', '+ Cadastrar Primeiro Cliente', 'small')}</div>
    `);
    return;
  }

  const items = clients.map(c => {
    const isAlready = existingNames.has((c.name || '').trim().toLowerCase()) || (c.phone && existingPhones.has(c.phone.trim()));
    const initials = (c.name || 'C').split(' ').map(n => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
    return `
      <label class="client-select-item ${isAlready ? 'already-added' : ''}">
        <input type="checkbox" name="clientId" value="${c.id}" ${isAlready ? 'disabled checked' : ''}>
        <div class="client-avatar" style="width:34px;height:34px;font-size:12px;">${e(initials)}</div>
        <div style="flex:1;">
          <strong>${e(c.name)}</strong> ${isAlready ? '<small style="color:var(--muted);">(Já nesta viagem)</small>' : ''}
          <div style="font-size:12px;color:var(--muted);">
            ${c.phone ? e(c.phone) : 'Sem telefone'} · ${c.trips_count > 0 ? `⭐ ${c.trips_count} viagens realizadas` : 'Novo cliente'}
          </div>
        </div>
      </label>
    `;
  }).join('');

  open(`
    <div class="eyebrow">Agilidade na Inclusão</div>
    <h2>👥 Puxar Passageiros da Carteira</h2>
    <form id="pull-clients-form" data-trip-id="${tripId}">
      <div class="client-select-list">${items}</div>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <span class="muted" style="font-size:12px;">Quem já está na viagem aparece desabilitado.</span>
        ${button('submit', 'Incluir Selecionados ↗', 'btn-whatsapp')}
      </div>
    </form>
  `);
}

function syncTempStopsFromDOM() {
  const labels = document.querySelectorAll('.stop-plan-label');
  const mins = document.querySelectorAll('.stop-plan-min');
  if (!labels.length) return;
  tempStops = Array.from(labels).map((el, i) => ({
    label: el.value,
    minutes: Number(mins[i]?.value) || 20
  }));
}

function tripForm(t = {}, presetType = null) {
  const type = presetType || t.trip_type || (t.published ? 'showcase' : 'group');
  const isSold = type === 'group' || type === 'sold';
  const currentStatus = t.trip_status || (isSold ? 'ongoing' : 'upcoming');

  tempPhotos = ['', '', ''];
  if (Array.isArray(t.photos)) {
    t.photos.slice(0, 3).forEach((p, idx) => { tempPhotos[idx] = p; });
  }
  tempStops = Array.isArray(t.stops_plan) && t.stops_plan.length
    ? t.stops_plan.map(s => ({ label: s.label || '', minutes: Number(s.minutes) || 20 }))
    : (isSold && !t.id ? [{ label: 'Parada Café e Banheiro', minutes: 20 }, { label: 'Parada para Almoço', minutes: 60 }] : []);

  open(`
    <div class="eyebrow">${isSold ? '⏱️ Viagem em Operação / Ao Vivo' : '🗺️ Futura Viagem para Venda'}</div>
    <h2>${t.id ? 'Editar Viagem' : (isSold ? 'Cadastrar Viagem em Operação' : 'Publicar Futura Viagem')}</h2>
    <p class="hint" style="margin-top:-4px;margin-bottom:16px;">
      ${isSold
      ? 'Informe Origem e Destino, programe as paradas e tempos e controle os avisos sonoros e vibratórios no ônibus.'
      : 'Adicione fotos reais, origem e destino e condições de parcelamento para vender no aplicativo.'}
    </p>

    <form id="trip-form" data-id="${e(t.id || '')}" data-trip-type="${isSold ? 'group' : 'showcase'}">
      <input type="hidden" name="trip_type" value="${isSold ? 'group' : 'showcase'}">

      <label for="title">${isSold ? 'Nome da Viagem / Grupo' : 'Título do Anúncio'}</label>
      <input id="title" name="title" value="${e(t.title || '')}" placeholder="${isSold ? 'Ex: Excursão Campos do Jordão - Grupo VIP' : 'Ex: Fim de Semana Mágico em Campos do Jordão'}" maxlength="100" required>

      <div class="form-row">
        <div>
          <label for="origin">Origem (Cidade de saída)</label>
          <input id="origin" name="origin" value="${e(t.origin || '')}" placeholder="Ex: São Paulo · SP" maxlength="100">
        </div>
        <div>
          <label for="destination">Destino</label>
          <input id="destination" name="destination" value="${e(t.destination || '')}" placeholder="Ex: Campos do Jordão · SP" maxlength="100" required>
        </div>
      </div>

      <div class="form-row">
        <div>
          <label for="date">Data de saída / embarque</label>
          <input id="date" name="date" type="date" value="${e(t.date || '')}" required>
        </div>
        <div>
          <label for="date_return">Data de retorno (opcional)</label>
          <input id="date_return" name="date_return" type="date" value="${e(t.date_return || '')}">
        </div>
      </div>

      <label for="trip_status">Situação da viagem no app</label>
      <select id="trip_status" name="trip_status">
        <option value="upcoming" ${currentStatus === 'upcoming' ? 'selected' : ''}>🗺️ Futura viagem (aberta para vendas)</option>
        <option value="ongoing" ${currentStatus === 'ongoing' ? 'selected' : ''}>⏱️ Viagem acontecendo agora (ao vivo)</option>
        <option value="finished" ${currentStatus === 'finished' ? 'selected' : ''}>✅ Viagem encerrada</option>
      </select>

      ${isSold ? `
        <input type="hidden" name="price" value="${t.price ?? 0}">
        <input type="hidden" name="installment_text" value="">
      ` : `
        <div class="form-row">
          <div>
            <label for="price">Valor por pessoa (R$)</label>
            <input id="price" name="price" type="number" min="0" step="0.01" value="${t.price ?? ''}" placeholder="Ex: 350.00" required>
          </div>
          <div>
            <label for="installment_text">Parcelamento (destaque)</label>
            <input id="installment_text" name="installment_text" value="${e(t.installment_text || '')}" placeholder="Ex: ou 3x de R$ 125 no cartão" maxlength="150">
          </div>
        </div>
      `}

      <div class="form-row">
        <div>
          <label for="capacity">Capacidade (Poltronas)</label>
          <input id="capacity" name="capacity" type="number" min="1" max="500" value="${t.capacity || 46}" required>
        </div>
        <div>
          <label for="meeting">Ponto de encontro e embarque</label>
          <input id="meeting" name="meeting" value="${e(t.meeting || '')}" maxlength="300" placeholder="Ex: Metrô Tietê às 06h30" required>
        </div>
      </div>

      <label for="description">Roteiro e Detalhes da Viagem</label>
      <textarea id="description" name="description" maxlength="2000" placeholder="Descreva os horários previstos, passeios inclusos e recomendações..." required>${e(t.description || '')}</textarea>

      <div id="stops-builder-container">
        ${renderStopsBuilder()}
      </div>

      <div id="trip-photos-container" style="margin-top:14px;">
        ${renderTripPhotoSlots()}
      </div>

      <label class="checkbox" style="margin-top:16px;">
        <input type="checkbox" name="published" ${isSold ? (t.published ? 'checked' : '') : (t.published !== 0 ? 'checked' : '')}>
        ${isSold ? 'Exibir também na aba pública do aplicativo' : 'Publicar ativamente em Futuras Viagens'}
      </label>

      ${button('submit', isSold ? (t.id ? 'Salvar Alterações ↗' : 'Salvar e Abrir Painel do Ônibus ↗') : (t.id ? 'Salvar Viagem ↗' : 'Publicar Futura Viagem ↗'))}
    </form>
  `);

  setupTripPhotoEvents();
}

function join(id) {
  const t = trips.find(t => t.id === id) || ongoingTrips.find(t => t.id === id);
  if (!t) return;
  if (me.role === 'guest') {
    if (me.participant.trip_id === id) {
      traveler();
      return;
    }
    toast('Você já está inscrito em outra viagem neste dispositivo.');
    return;
  }

  const hasPhotos = Array.isArray(t.photos) && t.photos.length > 0;
  const datesText = t.date_return ? `${date(t.date)} até ${date(t.date_return)}` : date(t.date);

  open(`
    <div class="eyebrow">Detalhes da Viagem</div>
    <h2>${e(t.title)}</h2>

    ${hasPhotos ? `
      <div class="trip-gallery-view">
        ${t.photos.map(p => `<img src="${p}" alt="Foto do local">`).join('')}
      </div>
    ` : ''}

    <p style="white-space:pre-wrap;">${e(t.description)}</p>

    <div class="notice">
      ${t.origin ? `🚌 <strong>Origem:</strong> ${e(t.origin)}<br>` : ''}
      📍 <strong>Destino:</strong> ${e(t.destination)}<br>
      📅 <strong>Data:</strong> ${datesText}<br>
      ${t.price > 0 ? `💵 <strong>Valor à vista:</strong> <span style="font-size:16px;font-weight:700;color:var(--green);">${money(t.price)}</span>` : ''}
      ${t.installment_text ? `<br>💳 <strong>Parcelamento:</strong> ${e(t.installment_text)}` : ''}
      <br>🚩 <strong>Ponto de encontro:</strong> ${e(t.meeting)}
    </div>

    <form id="join-form" data-id="${t.id}">
      <label for="name">Seu nome completo</label>
      <input id="name" name="name" maxlength="100" autocomplete="name" placeholder="Nome e sobrenome" required>

      <label for="phone">Telefone / WhatsApp (opcional)</label>
      <input id="phone" name="phone" type="tel" maxlength="30" autocomplete="tel" placeholder="(11) 99999-9999">

      ${button('submit', t.registered >= t.capacity ? 'Viagem lotada' : 'Quero participar ↗', '', t.registered >= t.capacity ? 'disabled' : '')}
    </form>
  `);
}

function timerPanel() {
  return `
    <section class="panel timer-panel">
      <span class="pill" id="stop-badge">Aguardando parada</span>
      <div class="timer-label" id="stop-label">Seu grupo sincronizado no mesmo tempo.</div>
      <div class="timer" id="timer" aria-label="Tempo restante">--:--</div>
      <div class="progress"><span id="progress"></span></div>
      <p id="timer-note" class="hint">Quando o guia iniciar uma parada, a contagem e os alertas aparecem aqui.</p>
      <div class="controls" style="flex-direction:column;gap:12px;align-items:center;">
        ${view === 'traveler' ? `
          <button class="btn-passenger-return ${me.participant?.present ? 'confirmed' : ''}" data-action="return" id="return-button">
            ${me.participant?.present ? '✓ Você confirmou presença no ônibus' : '🟢 JÁ VOLTEI AO ÔNIBUS ✓'}
          </button>
          ${button('sound', sound ? '🔔 Som e Vibração Ativados ✓' : '🔔 Ativar Som e Vibração', sound ? 'small light' : 'small amber', 'id="sound-button"')}
        ` : `
          <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;">
            ${button('sound', sound ? '🔔 Som e Vibração Ativados ✓' : '🔔 Ativar Som e Vibração', 'small outline', 'id="sound-button"')}
            ${button('cancel-stop', 'Encerrar parada', 'small outline')}
          </div>
        `}
      </div>
      <p class="hint">Avisos sonoros e vibratórios disparam aos 5 min, 1 min e ao encerrar o tempo.</p>
      <div id="connection" class="status-line" aria-live="polite">Conectando ao grupo…</div>
    </section>
  `;
}

function stopLocalTracking() {
  if (gpsWatchId !== null && navigator.geolocation) {
    try { navigator.geolocation.clearWatch(gpsWatchId); } catch {}
    gpsWatchId = null;
  }
  if (simTimer) {
    clearInterval(simTimer);
    simTimer = null;
  }
  if (tripMap) {
    try { tripMap.remove(); } catch {}
    tripMap = null;
    tripMapKey = '';
    busMarker = null;
    routePoints = [];
  }
}

async function geocodePlace(query) {
  const clean = (query || '').replace(/[·•]/g, ',').trim();
  if (!clean) return null;
  if (geoCache.has(clean)) return geoCache.get(clean);
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(clean)}`;
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await r.json();
    if (Array.isArray(data) && data[0]) {
      const pt = [Number(data[0].lat), Number(data[0].lon)];
      geoCache.set(clean, pt);
      return pt;
    }
  } catch {}
  return null;
}

async function updateTripMap(trip) {
  const container = document.querySelector('#trip-map-canvas');
  const statusEl = document.querySelector('#map-status-pill');
  if (!container || !window.L || !trip) return;

  const key = `${trip.id}|${trip.origin || ''}|${trip.destination || ''}`;
  if (tripMap && tripMapKey !== key) {
    try { tripMap.remove(); } catch {}
    tripMap = null;
    busMarker = null;
    routePoints = [];
  }

  if (!tripMap) {
    tripMapKey = key;
    tripMap = window.L.map(container, { scrollWheelZoom: false }).setView([-23.5505, -46.6333], 7);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap'
    }).addTo(tripMap);

    const originQuery = trip.origin || 'São Paulo, SP';
    const destQuery = trip.destination || 'Campos do Jordão, SP';
    const [origPt, destPt] = await Promise.all([geocodePlace(originQuery), geocodePlace(destQuery)]);

    if (!tripMap || tripMapKey !== key) return;

    const boundsPts = [];
    if (origPt) {
      const origIcon = window.L.divIcon({ className: '', html: '<div class="map-pin-icon">🚩</div>', iconSize: [34, 34], iconAnchor: [17, 17] });
      window.L.marker(origPt, { icon: origIcon }).addTo(tripMap).bindPopup(`<b>Origem:</b> ${e(trip.origin || trip.meeting)}`);
      boundsPts.push(origPt);
    }
    if (destPt) {
      const destIcon = window.L.divIcon({ className: '', html: '<div class="map-pin-icon dest">🏁</div>', iconSize: [34, 34], iconAnchor: [17, 17] });
      window.L.marker(destPt, { icon: destIcon }).addTo(tripMap).bindPopup(`<b>Destino:</b> ${e(trip.destination)}`);
      boundsPts.push(destPt);
    }

    if (origPt && destPt) {
      let drawn = false;
      try {
        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${origPt[1]},${origPt[0]};${destPt[1]},${destPt[0]}?overview=full&geometries=geojson`;
        const rr = await fetch(osrmUrl);
        const rj = await rr.json();
        const coords = rj?.routes?.[0]?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length > 1) {
          routePoints = coords.map(([lng, lat]) => [lat, lng]);
          window.L.polyline(routePoints, { color: '#145044', weight: 5, opacity: 0.85 }).addTo(tripMap);
          drawn = true;
        }
      } catch {}
      if (!drawn) {
        routePoints = [origPt, destPt];
        window.L.polyline(routePoints, { color: '#145044', weight: 4, dashArray: '8 8', opacity: 0.8 }).addTo(tripMap);
      }
      tripMap.fitBounds(window.L.latLngBounds(boundsPts), { padding: [36, 36] });
    } else if (destPt) {
      routePoints = [destPt];
      tripMap.setView(destPt, 12);
    } else if (origPt) {
      routePoints = [origPt];
      tripMap.setView(origPt, 12);
    }
  }

  const hasLive = Number.isFinite(Number(trip.live_lat)) && Number.isFinite(Number(trip.live_lng)) && trip.live_lat !== null && trip.live_lng !== null;
  if (hasLive) {
    const pos = [Number(trip.live_lat), Number(trip.live_lng)];
    if (!busMarker) {
      const busIcon = window.L.divIcon({ className: '', html: '<div class="map-pin-icon bus">🚌</div>', iconSize: [38, 38], iconAnchor: [19, 19] });
      busMarker = window.L.marker(pos, { icon: busIcon, zIndexOffset: 500 }).addTo(tripMap).bindPopup('<b>🚌 Ônibus ao vivo</b>');
    } else {
      busMarker.setLatLng(pos);
    }
    if (statusEl) {
      const secs = trip.live_updated_at ? Math.max(0, Math.round((Date.now() - trip.live_updated_at) / 1000)) : 0;
      statusEl.className = 'pill live';
      statusEl.innerHTML = `<span class="live-dot"></span> Ônibus ao vivo (há ${secs}s)`;
    }
  } else {
    if (busMarker) {
      tripMap.removeLayer(busMarker);
      busMarker = null;
    }
    if (statusEl) {
      statusEl.className = 'pill';
      statusEl.textContent = '📍 Rota Origem → Destino';
    }
  }
}

async function startGuideGps() {
  if (!activeId) return;
  if (!navigator.geolocation) {
    toast('GPS não disponível neste navegador. Use "Simular trajeto" para testar no mapa.');
    return;
  }
  toast('Ativando GPS do ônibus ao vivo…');
  gpsWatchId = navigator.geolocation.watchPosition(
    async pos => {
      try {
        await api(`/trips/${activeId}/location`, 'POST', {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude
        });
        const btn = document.querySelector('#gps-toggle-btn');
        if (btn) btn.textContent = '⏹ Parar GPS do Ônibus';
        await sync();
      } catch {}
    },
    () => {
      toast('Não foi possível acessar o GPS (requer permissão/HTTPS). Você pode usar "Simular trajeto"!');
      stopGuideGps(false);
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
  );
}

async function stopGuideGps(notifyServer = true) {
  if (gpsWatchId !== null && navigator.geolocation) {
    try { navigator.geolocation.clearWatch(gpsWatchId); } catch {}
    gpsWatchId = null;
  }
  if (simTimer) {
    clearInterval(simTimer);
    simTimer = null;
  }
  const btn = document.querySelector('#gps-toggle-btn');
  if (btn) btn.textContent = '📍 Ligar GPS do Ônibus ao Vivo';
  if (notifyServer && activeId) {
    try {
      await api(`/trips/${activeId}/location`, 'POST', { stop: true });
      toast('Compartilhamento de GPS encerrado.');
      await sync();
    } catch {}
  }
}

async function startSimRoute() {
  if (!activeId) return;
  if (simTimer) {
    await stopGuideGps(true);
    return;
  }
  if (!routePoints || routePoints.length < 2) {
    toast('Aguarde o mapa carregar a rota Origem → Destino para simular.');
    return;
  }
  const totalSteps = 20;
  let step = 0;
  toast('Simulando trajeto do ônibus ao vivo no mapa!');
  const sendStep = async () => {
    const idx = Math.min(routePoints.length - 1, Math.round((step / totalSteps) * (routePoints.length - 1)));
    const [lat, lng] = routePoints[idx];
    try {
      await api(`/trips/${activeId}/location`, 'POST', { lat, lng });
      await sync();
    } catch {}
    step++;
    if (step > totalSteps) {
      clearInterval(simTimer);
      simTimer = null;
      toast('Simulação concluída: o ônibus chegou ao destino! 🏁');
    }
  };
  await sendStep();
  simTimer = setInterval(sendStep, 2500);
}

async function travelerAreaView() {
  if (me.role === 'guest') {
    await traveler();
    return;
  }
  stopLocalTracking();
  view = 'traveler-area';
  activeId = null;
  updateActiveTab('traveler');
  await loadOngoingTrips();

  app.innerHTML = `
    <div style="margin-bottom:14px;">
      ${button('home', '← Voltar ao Início', 'small outline')}
    </div>

    <section class="view-hero live-hero">
      <div>
        <div class="eyebrow no-bottom">Viajante ↔ Guia Conectados</div>
        <h1>🧳 Área do Viajante</h1>
        <p>Conecte-se à sua viagem com o código fornecido pelo guia para acompanhar o mapinha da saída até a chegada, receber alertas sonoros/vibratórios nas paradas e falar direto com o guia.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${button('ongoing-trips', '⏱️ Viagens acontecendo', 'small light')}
        ${button('future-trips', '🗺️ Futuras viagens', 'small outline')}
      </div>
    </section>

    <div class="traveler-connect-grid">
      <section class="panel">
        <div class="eyebrow no-bottom">Conexão Rápida</div>
        <h2 style="margin-top:4px;">Entrar com Código da Viagem</h2>
        <p class="muted" style="margin-top:0;">Peça ao seu guia o código de 6 dígitos (ex: <b>A7K92B</b>) e conecte-se instantaneamente.</p>

        <form id="traveler-connect-form">
          <label for="tc-code">Código da Viagem</label>
          <input id="tc-code" name="code" class="join-code-input" placeholder="EX: A7K92B" maxlength="10" autocomplete="off" required>

          <label for="tc-name">Seu Nome Completo</label>
          <input id="tc-name" name="name" placeholder="Ex: Maria da Silva" maxlength="100" autocomplete="name" required>

          <label for="tc-phone">Seu WhatsApp (opcional)</label>
          <input id="tc-phone" name="phone" type="tel" placeholder="(11) 99999-9999" maxlength="30" autocomplete="tel">

          ${button('submit', '🔗 Conectar ao Guia e Abrir Mapinha ↗')}
        </form>
      </section>

      <section class="panel">
        <div class="eyebrow no-bottom">O que você acompanha aqui</div>
        <h3 style="margin-top:4px;">Tudo na palma da mão durante a viagem</h3>
        <ul class="pricing-features" style="margin:14px 0;">
          <li><b>🗺️</b> <strong>Mapinha do trajeto</strong> da saída (Origem) até a chegada (Destino), com o ônibus se movendo ao vivo</li>
          <li><b>⏱️</b> <strong>Contagem regressiva das paradas</strong> com avisos sonoros e vibração no seu celular</li>
          <li><b>💬</b> <strong>Canal direto Viajante ↔ Guia</strong> para avisar se está chegando ou pedir ajuda</li>
          <li><b>🟢</b> <strong>Botão "Já voltei ao ônibus"</strong> para o guia saber que você já embarcou</li>
        </ul>

        ${ongoingTrips.length ? `
          <div style="margin-top:18px;border-top:1px solid var(--line);padding-top:14px;">
            <strong style="font-size:13px;display:block;margin-bottom:10px;">🚌 Viagens ao vivo disponíveis agora:</strong>
            <div class="stop-chip-list">
              ${ongoingTrips.slice(0, 4).map(t => `
                <div class="stop-chip">
                  <div>
                    <strong>${e(t.title)}</strong>
                    <div class="hint" style="margin:0;">${e(t.origin ? `${t.origin} → ${t.destination}` : t.destination)}</div>
                  </div>
                  ${t.published ? button('join', 'Conectar ↗', 'small', `data-id="${e(t.id)}"`) : `<span class="pill">Use o código do guia</span>`}
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </section>
    </div>
  `;
}

function renderChatPanel(isGuide) {
  return `
    <section class="panel chat-panel">
      <div class="panel-title" style="margin-bottom:12px;">
        <h3>💬 Bate-papo da Viagem</h3>
        <div style="display:flex;gap:8px;align-items:center;">
          ${!isGuide ? '<div id="traveler-guide-wa"></div>' : ''}
          <span class="pill">Ao vivo</span>
        </div>
      </div>

      <div class="chat-tabs">
        <button type="button" class="chat-tab-btn ${chatTab === 'group' ? 'active' : ''}" data-action="chat-tab" data-tab="group">
          💬 Chat do Grupo <span class="chat-unread-badge" id="chat-badge-group" hidden>0</span>
        </button>
        <button type="button" class="chat-tab-btn ${chatTab === 'private' ? 'active' : ''}" data-action="chat-tab" data-tab="private">
          🔒 ${isGuide ? 'Privado (1-a-1)' : 'Privado com o Guia'} <span class="chat-unread-badge" id="chat-badge-private" hidden>0</span>
        </button>
      </div>

      ${isGuide ? `
        <div class="chat-private-bar" id="chat-private-bar" ${chatTab === 'private' ? '' : 'hidden'}>
          <select id="private-target-select" aria-label="Escolher viajante para conversa privada">
            <option value="">Selecione um viajante…</option>
          </select>
        </div>
      ` : `
        <div class="quick-traveler-actions">
          <button type="button" class="button small outline" data-action="quick-traveler-msg" data-msg="🏃 Estou a caminho do ônibus!">🏃 Estou chegando</button>
          <button type="button" class="button small outline" data-action="quick-traveler-msg" data-msg="🆘 Guia, preciso de ajuda por favor.">🆘 Preciso de ajuda</button>
        </div>
      `}

      <div id="chat-feed" class="chat-feed">
        <p class="hint" style="text-align:center;margin:auto;">Carregando conversas…</p>
      </div>

      <div id="chat-photo-preview-box" hidden></div>

      <form id="chat-form" class="chat-composer">
        <label class="chat-photo-btn" title="Enviar foto no bate-papo" style="margin:0;">
          📷
          <input type="file" id="chat-photo-input" accept="image/*">
        </label>
        <input type="text" id="chat-input" name="text" placeholder="${isGuide ? 'Escreva uma mensagem para o grupo ou viajante…' : 'Digite sua mensagem para o guia ou grupo…'}" maxlength="1000" autocomplete="off">
        ${button('submit', 'Enviar ➤', 'small chat-send-btn')}
      </form>
    </section>
  `;
}

function updateChatPhotoPreview() {
  const box = document.querySelector('#chat-photo-preview-box');
  if (!box) return;
  if (!chatPhotoDraft) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = `
    <div class="chat-photo-preview">
      <img src="${chatPhotoDraft}" alt="Prévia da foto">
      <div style="flex:1;font-size:12px;">
        <strong>Foto anexada</strong>
        <div class="hint" style="margin:0;">Clique em Enviar ➤ para compartilhar no chat</div>
      </div>
      <button type="button" class="button small outline" data-action="clear-chat-photo" style="padding:6px 10px;">✕</button>
    </div>
  `;
}

async function manage(id) {
  stopLocalTracking();
  view = 'manage';
  activeId = id;
  state = null;
  participants = [];
  presenceFilter = 'all';
  chatTab = 'group';
  privateTargetId = '';
  chatPhotoDraft = '';
  lastMsgId = '';
  updateActiveTab('account');

  app.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:15px;">
      ${button('guide', '← Voltar ao Painel do Guia', 'outline small')}
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${button('share-group-wa', '📲 Convidar no WhatsApp', 'small btn-whatsapp', `data-id="${id}"`)}
        ${button('edit-trip', '⚙️ Editar Viagem e Paradas', 'small outline', `data-id="${id}"`)}
      </div>
    </div>

    <div class="page-heading" style="margin-top:0;">
      <div class="eyebrow">🚌 Painel de Bordo & Gestão do Ônibus</div>
      <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:14px;">
        <div>
          <h1 id="trip-heading" style="margin-bottom:4px;">Carregando viagem…</h1>
          <p id="trip-meta" class="muted" style="margin:0;"></p>
        </div>
        <div class="join-code-badge" id="manage-join-code-box">
          <div>
            <small style="display:block;font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase;">Código p/ Área do Viajante</small>
            <strong id="manage-join-code">------</strong>
          </div>
          ${button('copy-join-code', 'Copiar', 'small outline')}
        </div>
      </div>
      <div id="manage-route-banner" style="margin-top:12px;"></div>
    </div>

    <div class="workspace">
      <div>
        ${timerPanel()}

        <section class="panel">
          <div class="panel-title">
            <h3>🗺️ Mapinha da Viagem (Saída → Chegada)</h3>
            <span class="pill" id="map-status-pill">📍 Rota Origem → Destino</span>
          </div>
          <div id="trip-map-canvas" class="trip-map-canvas"></div>
          <div class="map-legend">
            <div class="map-legend-items">
              <span>🚩 Origem</span>
              <span>🚌 Ônibus ao vivo</span>
              <span>🏁 Destino</span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${button('toggle-gps', '📍 Ligar GPS do Ônibus ao Vivo', 'small', 'id="gps-toggle-btn"')}
              ${button('simulate-route', '🧪 Simular trajeto', 'small outline')}
            </div>
          </div>
        </section>

        <section class="panel" id="planned-stops-panel" hidden>
          <div class="panel-title">
            <h3>Paradas Programadas</h3>
            <span class="pill">1 toque para iniciar</span>
          </div>
          <div id="planned-stops-list" class="stop-chip-list"></div>
        </section>

        <section class="panel">
          <div class="panel-title">
            <h3>Iniciar Parada Personalizada</h3>
            <span class="pill">Cronômetro do Ônibus</span>
          </div>
          <form id="stop-form">
            <label for="label">Local ou motivo da parada</label>
            <input id="label" name="label" value="Parada para lanche e banheiro" maxlength="200" required>
            <div class="form-row">
              <div>
                <label for="minutes">Minutos de parada</label>
                <input id="minutes" name="minutes" type="number" min="0" max="240" value="20" required>
              </div>
              <div>
                <label for="seconds">Segundos</label>
                <input id="seconds" name="seconds" type="number" min="0" max="59" value="0" required>
              </div>
            </div>
            <p class="hint">Ao iniciar, a contagem começa em tempo real nos celulares de todos os participantes com aviso sonoro e vibração.</p>
            ${button('submit', 'Iniciar contagem para o grupo ↗')}
          </form>
        </section>

        <section class="panel">
          <h3>Link de Acesso dos Passageiros</h3>
          <p class="hint">Envie no WhatsApp do grupo ou informe o código da viagem para entrarem pela Área do Viajante.</p>
          <div class="link-box">
            <input aria-label="Link de inscrição" id="invite-link" readonly value="${e(location.origin + '/?trip=' + id)}">
            ${button('copy', 'Copiar link', 'small outline')}
          </div>
        </section>
      </div>

      <div>
        <section class="panel">
          <div class="panel-title" style="margin-bottom:12px;">
            <h3>Chamada & Passageiros</h3>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${button('pull-clients', '👥 Puxar da Carteira', 'small btn-whatsapp', `data-trip-id="${id}"`)}
              ${button('add-person', '+ Novo', 'small outline')}
              ${button('batch-add-people', '+ Colar Lista', 'small light')}
            </div>
          </div>

          <div class="presence-filter-bar">
            <button class="presence-filter-btn ${presenceFilter === 'all' ? 'active' : ''}" data-action="filter-presence" data-filter="all">
              Todos (<span id="stat-total">0</span>)
            </button>
            <button class="presence-filter-btn ${presenceFilter === 'missing' ? 'active' : ''}" data-action="filter-presence" data-filter="missing">
              🔴 Ausentes (<span id="stat-missing">0</span>)
            </button>
            <button class="presence-filter-btn ${presenceFilter === 'present' ? 'active' : ''}" data-action="filter-presence" data-filter="present">
              🟢 No ônibus (<span id="stat-present">0</span>)
            </button>
          </div>

          <div id="people"></div>
        </section>

        ${renderChatPanel(true)}
      </div>
    </div>
  `;
  await sync();
}

async function traveler() {
  if (me.role !== 'guest') {
    await travelerAreaView();
    return;
  }
  stopLocalTracking();
  view = 'traveler';
  activeId = me.participant.trip_id;
  state = null;
  chatTab = 'group';
  chatPhotoDraft = '';
  lastMsgId = '';
  updateActiveTab('traveler');

  app.innerHTML = `
    <div id="traveler-company-header"></div>

    <div class="banner">
      <div>
        <div class="eyebrow" style="color:var(--lime);">🧳 Área do Viajante · Olá, ${e(me.participant.name.split(' ')[0])}</div>
        <h2 id="trip-heading">Sua viagem</h2>
        <p id="trip-meta"></p>
      </div>
      <span class="pill" style="background:rgba(255,255,255,0.18);color:#fff;">Conectado ao Guia ✓</span>
    </div>

    <div id="traveler-route-banner" style="margin-top:16px;"></div>

    <div class="workspace">
      <div>
        <section class="panel">
          <div class="panel-title">
            <h3>🗺️ Mapinha da Viagem (Saída → Chegada)</h3>
            <span class="pill" id="map-status-pill">📍 Rota Origem → Destino</span>
          </div>
          <div id="trip-map-canvas" class="trip-map-canvas"></div>
          <div class="map-legend">
            <div class="map-legend-items">
              <span>🚩 Origem</span>
              <span>🚌 Ônibus ao vivo</span>
              <span>🏁 Destino</span>
            </div>
          </div>
        </section>

        ${timerPanel()}

        <section class="panel" id="traveler-stops-panel" hidden>
          <h3>📍 Paradas e Tempos da Viagem</h3>
          <div id="traveler-stops-list" class="stop-chip-list"></div>
        </section>

        <section class="panel">
          <h3>🚩 Nosso ponto de encontro</h3>
          <p id="meeting"></p>
        </section>
      </div>

      <div>
        ${renderChatPanel(false)}
      </div>
    </div>

    <div class="spaced-block">
      ${button('logout', 'Sair desta viagem', 'small outline')}
    </div>
  `;
  await sync();
}

function drawMessages() {
  const feed = document.querySelector('#chat-feed');
  if (!feed || !state) return;

  const isGuide = view === 'manage';
  const all = Array.isArray(state.messages) ? state.messages : [];

  // Notificação discreta quando chega nova mensagem do outro lado
  const newest = all[0];
  if (newest && newest.id !== lastMsgId) {
    const hadPrevious = Boolean(lastMsgId);
    lastMsgId = newest.id;
    const fromOther = isGuide ? newest.sender_role === 'traveler' : newest.sender_role !== 'traveler';
    if (hadPrevious && fromOther) {
      playToneSequence([[740, 0.1, 0.05], [988, 0.12, 0.04]]);
      vibrateDevice([90]);
      const tag = newest.channel === 'private' ? '🔒 Privado' : '💬 Grupo';
      toast(`${tag} · ${newest.sender_name || 'Nova mensagem'}: ${(newest.text || '📷 Foto').slice(0, 60)}`);
    }
  }

  const groupMsgs = all.filter(m => !m.channel || m.channel === 'group');
  const privateMsgs = all.filter(m => m.channel === 'private');

  const gBadge = document.querySelector('#chat-badge-group');
  const pBadge = document.querySelector('#chat-badge-private');
  if (gBadge) {
    gBadge.hidden = groupMsgs.length === 0;
    gBadge.textContent = String(groupMsgs.length);
  }
  if (pBadge) {
    pBadge.hidden = privateMsgs.length === 0;
    pBadge.textContent = String(privateMsgs.length);
  }

  // Para o Guia, atualiza seletor de viajantes no chat privado
  if (isGuide) {
    const sel = document.querySelector('#private-target-select');
    if (sel) {
      const privCounts = new Map();
      for (const pm of privateMsgs) {
        if (pm.participant_id) privCounts.set(pm.participant_id, (privCounts.get(pm.participant_id) || 0) + 1);
      }
      if (!privateTargetId && privateMsgs.length && privateMsgs[0].participant_id) {
        privateTargetId = privateMsgs[0].participant_id;
      } else if (!privateTargetId && participants.length) {
        privateTargetId = participants[0].id;
      }
      const prevVal = privateTargetId;
      sel.innerHTML = participants.length
        ? participants.map(p => {
          const c = privCounts.get(p.id) || 0;
          return `<option value="${e(p.id)}" ${p.id === prevVal ? 'selected' : ''}>${c ? `💬 (${c}) ` : ''}${e(p.name)}${p.phone ? ' · ' + e(p.phone) : ''}</option>`;
        }).join('')
        : '<option value="">Nenhum viajante cadastrado ainda</option>';
    }
  }

  let visible = [];
  if (chatTab === 'group') {
    visible = [...groupMsgs].reverse();
  } else {
    visible = isGuide
      ? [...privateMsgs.filter(m => m.participant_id === privateTargetId)].reverse()
      : [...privateMsgs].reverse();
  }

  const wasNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 70;

  feed.innerHTML = visible.length ? visible.map(m => {
    const isTravelerMsg = m.sender_role === 'traveler';
    const isMine = isGuide ? !isTravelerMsg : isTravelerMsg;
    const who = isTravelerMsg ? `🧳 ${e(m.sender_name || 'Viajante')}` : `🚌 ${e(m.sender_name || 'Guia')}`;
    const timeStr = new Date(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return `
      <div class="chat-bubble ${isMine ? 'mine' : 'theirs'}">
        <div class="chat-bubble-head">
          <span>${who}</span>
          <span>${timeStr}</span>
        </div>
        ${m.text ? `<p>${e(m.text)}</p>` : ''}
        ${m.photo_data ? `<img src="${m.photo_data}" class="chat-bubble-photo" data-action="view-chat-photo" alt="Foto enviada no chat">` : ''}
      </div>
    `;
  }).join('') : `
    <p class="hint" style="text-align:center;margin:auto;max-width:280px;">
      ${chatTab === 'private'
        ? (isGuide ? 'Nenhuma mensagem privada com este viajante ainda. Envie a primeira mensagem abaixo!' : 'Envie uma mensagem privada direto para o guia — só vocês dois enxergam.')
        : 'Bate-papo do grupo aberto! Envie uma mensagem ou foto para todos na viagem.'}
    </p>
  `;

  if (wasNearBottom || visible.length <= 5) {
    feed.scrollTop = feed.scrollHeight;
  }
}

function drawPeople() {
  const el = document.querySelector('#people');
  if (!el) return;

  const total = participants.length;
  const presentCount = participants.filter(p => p.present).length;
  const missingCount = total - presentCount;

  const statTotal = document.querySelector('#stat-total');
  const statPresent = document.querySelector('#stat-present');
  const statMissing = document.querySelector('#stat-missing');
  if (statTotal) statTotal.textContent = total;
  if (statPresent) statPresent.textContent = presentCount;
  if (statMissing) statMissing.textContent = missingCount;

  const filtered = participants.filter(p => {
    if (presenceFilter === 'present') return p.present;
    if (presenceFilter === 'missing') return !p.present;
    return true;
  });

  el.innerHTML = filtered.length ? filtered.map(p => `
    <div class="person">
      <div class="person-avatar">${e(p.name.slice(0, 2).toUpperCase())}</div>
      <div class="person-main">
        <strong>${e(p.name)}</strong>
        <small>${e(p.phone || 'Sem telefone')}</small>
      </div>
      <button class="btn-whatsapp-sm" data-action="person-wa" data-id="${p.id}" data-name="${e(p.name)}" data-phone="${e(p.phone || '')}" title="Enviar link exclusivo pelo WhatsApp">
        📲 WhatsApp
      </button>
      <button class="presence ${p.present ? 'yes' : ''}" data-action="presence" data-id="${p.id}" data-present="${p.present ? 0 : 1}">
        ${p.present ? '✓ No ônibus' : 'Confirmar volta'}
      </button>
      <button class="presence" style="color:var(--red);border-color:#f6c8c8;" data-action="remove-person" data-id="${p.id}" data-name="${e(p.name)}" title="Remover participante">
        ✕
      </button>
    </div>
  `).join('') : `
    <div style="text-align:center;padding:25px 15px;color:var(--muted);font-size:13px;">
      ${participants.length ? 'Nenhum participante nesta categoria de filtro.' : 'Nenhum participante cadastrado ainda. Use "+ Colar Lista" ou "Puxar da Carteira".'}
    </div>
  `;
}

async function sync() {
  if (view === 'ongoing') {
    if (polling) return;
    polling = true;
    try {
      await loadOngoingTrips();
      const container = document.querySelector('#ongoing-container');
      if (container && view === 'ongoing') {
        container.innerHTML = ongoingTrips.length
          ? ongoingTrips.map(renderOngoingCard).join('')
          : container.innerHTML;
        tickOngoingCards();
      }
    } finally {
      polling = false;
    }
    return;
  }

  if (!activeId || polling) return;
  const id = activeId;
  polling = true;
  try {
    const started = Date.now(), v = await api('/trips/' + id + '/state');
    if (activeId !== id) return;
    state = v;
    offset = v.serverTime - (started + Date.now()) / 2;
    connected = true;
    lastSync = Date.now();

    document.querySelector('#trip-heading').textContent = v.trip.title;
    const datesText = v.trip.date_return ? `${date(v.trip.date)} até ${date(v.trip.date_return)}` : date(v.trip.date);
    document.querySelector('#trip-meta').textContent = `${v.trip.origin ? v.trip.origin + ' → ' : ''}${v.trip.destination} · ${datesText} · ${v.trip.registered} participantes`;

    const routeHtml = `
      <div class="ongoing-route-box" style="margin:0;">
        <div class="route-point"><small>Origem / Embarque</small><strong>${e(v.trip.origin || v.trip.meeting)}</strong></div>
        <div class="route-connector">━━🚌━━▶</div>
        <div class="route-point dest"><small>Destino</small><strong>${e(v.trip.destination)}</strong></div>
      </div>
    `;

    const stopsPlan = Array.isArray(v.trip.stops_plan) ? v.trip.stops_plan : [];

    if (view === 'manage') {
      const mRoute = document.querySelector('#manage-route-banner');
      if (mRoute) mRoute.innerHTML = routeHtml;

      const codeEl = document.querySelector('#manage-join-code');
      if (codeEl && v.trip.join_code) codeEl.textContent = v.trip.join_code;

      const pPanel = document.querySelector('#planned-stops-panel');
      const pList = document.querySelector('#planned-stops-list');
      if (pPanel && pList) {
        if (stopsPlan.length) {
          pPanel.hidden = false;
          pList.innerHTML = stopsPlan.map((st, idx) => `
            <div class="stop-chip">
              <div class="stop-chip-left">
                <span class="stop-num">${idx + 1}</span>
                <strong>${e(st.label)}</strong>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="stop-time-pill">⏱ ${Number(st.minutes)} min</span>
                <button class="button small" style="padding:6px 12px;font-size:12px;" data-action="quick-start-stop" data-trip-id="${e(id)}" data-label="${e(st.label)}" data-minutes="${Number(st.minutes)}">▶ Iniciar</button>
              </div>
            </div>
          `).join('');
        } else {
          pPanel.hidden = true;
        }
      }

      participants = await api('/trips/' + id + '/participants');
      if (activeId === id) drawPeople();
    }

    if (view === 'traveler') {
      const tRoute = document.querySelector('#traveler-route-banner');
      if (tRoute) tRoute.innerHTML = routeHtml;

      const tsPanel = document.querySelector('#traveler-stops-panel');
      const tsList = document.querySelector('#traveler-stops-list');
      if (tsPanel && tsList) {
        if (stopsPlan.length) {
          tsPanel.hidden = false;
          tsList.innerHTML = stopsPlan.map((st, idx) => `
            <div class="stop-chip">
              <div class="stop-chip-left">
                <span class="stop-num">${idx + 1}</span>
                <strong>${e(st.label)}</strong>
              </div>
              <span class="stop-time-pill">⏱ ${Number(st.minutes)} min</span>
            </div>
          `).join('');
        } else {
          tsPanel.hidden = true;
        }
      }

      document.querySelector('#meeting').textContent = v.trip.meeting;
      const compHeader = document.querySelector('#traveler-company-header');
      if (compHeader && v.company) {
        compHeader.innerHTML = `
          <div class="company-banner-header">
            ${v.company.logo ? `<img src="${v.company.logo}" class="company-logo-img" alt="Logo">` : `<div class="company-logo-fallback">🏢</div>`}
            <div>
              <strong style="font-size:16px;">${e(v.company.name)}</strong>
              <small style="display:block;color:var(--muted)">Viagem organizada por ${e(v.company.guide_name || 'Guia')}</small>
            </div>
          </div>
        `;
      }
      const guideWaBox = document.querySelector('#traveler-guide-wa');
      if (guideWaBox && v.company?.phone) {
        const clean = v.company.phone.replace(/\D/g, '');
        const phoneParam = clean.length >= 10 ? (clean.startsWith('55') ? clean : '55' + clean) : '';
        if (phoneParam) {
          const waMsg = `Olá ${v.company.guide_name || 'Guia'}! Sou ${me.participant?.name || 'viajante'} da viagem "${v.trip.title}".`;
          guideWaBox.innerHTML = `<a href="https://api.whatsapp.com/send?phone=${phoneParam}&text=${encodeURIComponent(waMsg)}" target="_blank" class="button btn-whatsapp small" style="text-decoration:none;">📲 WhatsApp do Guia</a>`;
        }
      }

      const current = await api('/me');
      if (activeId !== id) return;
      me = current;
      const b = document.querySelector('#return-button');
      if (b) {
        b.classList.toggle('confirmed', Boolean(me.participant.present));
        b.textContent = me.participant.present ? '✓ Você confirmou presença no ônibus' : '🟢 JÁ VOLTEI AO ÔNIBUS ✓';
      }
    }

    updateTripMap(v.trip);
    drawMessages();
    tick();
  } catch (err) {
    connected = false;
    tick();
  } finally {
    polling = false;
  }
}

function tick() {
  if (view === 'ongoing') {
    tickOngoingCards();
    return;
  }

  const el = document.querySelector('#timer');
  if (!el) return;
  const c = document.querySelector('#connection');
  c.textContent = connected ? `Conectado · atualizado há ${Math.round((Date.now() - lastSync) / 1000)}s` : 'Sem conexão · aguardando reconexão';
  c.classList.toggle('error', !connected);

  const stop = state?.stop;
  if (!stop || stop.cancelled) {
    el.textContent = '--:--';
    el.classList.remove('expired');
    document.querySelector('#stop-badge').textContent = stop?.cancelled ? 'Parada encerrada' : 'Aguardando parada';
    document.querySelector('#progress').style.width = '0%';
    document.querySelector('#timer-note').textContent = stop?.cancelled ? 'O guia encerrou esta parada.' : 'Quando o guia iniciar, a contagem aparece aqui.';
    return;
  }

  const remaining = Math.max(0, Math.ceil((stop.ends_at - Date.now() - offset) / 1000));
  el.textContent = String(Math.floor(remaining / 60)).padStart(2, '0') + ':' + String(remaining % 60).padStart(2, '0');
  el.classList.toggle('expired', !remaining);
  document.querySelector('#stop-label').textContent = stop.label;
  document.querySelector('#stop-badge').textContent = remaining ? 'Parada em andamento' : 'Hora de voltar!';
  document.querySelector('#progress').style.width = Math.min(100, (remaining / stop.duration) * 100) + '%';
  document.querySelector('#timer-note').textContent = remaining ? 'Aproveite a pausa e volte antes de o tempo acabar.' : 'A parada terminou. Retorne imediatamente ao ônibus.';

  checkStopMilestones(stop.id, remaining, stop.duration);
}

document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-action]');
  if (!b || b.disabled) return;
  const a = b.dataset.action;

  if (b.tagName === 'A' && a === 'home') ev.preventDefault();

  try {
    if (a === 'submit') return;
    if (a === 'close') close();
    else if (a === 'dismiss-play-bar') {
      sessionStorage.setItem('guiaup-play-bar-dismissed', '1');
      const bar = document.querySelector('#play-store-bar');
      if (bar) bar.hidden = true;
    }
    else if (a === 'home') {
      await Promise.all([loadTrips(), loadOngoingTrips()]);
      home();
    }
    else if (a === 'future-trips' || a === 'explore') {
      await futureTripsView();
    }
    else if (a === 'clear-future-search') {
      futureSearch = '';
      const input = document.querySelector('#future-search-input');
      if (input) input.value = '';
      const grid = document.querySelector('#future-trips-grid');
      if (grid) grid.innerHTML = renderFutureCards();
    }
    else if (a === 'ongoing-trips') {
      await ongoingTripsView();
    }
    else if (a === 'traveler-area') {
      await travelerAreaView();
    }
    else if (a === 'copy-agency-link') {
      const url = b.dataset.url || document.querySelector('#agency-exclusive-url')?.value || '';
      if (url) {
        try {
          await navigator.clipboard.writeText(url);
          toast('Link exclusivo da sua agência copiado!');
        } catch {
          toast('Copie o link exclusivo exibido no campo.');
        }
      }
    }
    else if (a === 'share-agency-wa') {
      const url = b.dataset.url || '';
      const company = me.guide?.company_name || 'Nossa Agência';
      const msg = `🚌 *${company} no GuiaUp!*\n\nAcesse nosso app exclusivo para ver nossas próximas viagens, acompanhar passeios ao vivo e falar direto com a nossa equipe:\n\n👉 ${url}`;
      window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    }
    else if (a === 'preview-agency') {
      const slug = b.dataset.slug;
      if (slug && await loadAgencyBySlug(slug)) {
        history.replaceState({}, '', '/?agencia=' + encodeURIComponent(slug));
        home();
      }
    }
    else if (a === 'exit-agency-mode') {
      agencyContext = null;
      history.replaceState({}, '', '/');
      await Promise.all([loadTrips(), loadOngoingTrips()]);
      home();
    }
    else if (a === 'copy-join-code') {
      const code = state?.trip?.join_code || document.querySelector('#manage-join-code')?.textContent || '';
      if (code && code !== '------') {
        try {
          await navigator.clipboard.writeText(code);
          toast(`Código ${code} copiado! Passe para os viajantes entrarem na Área do Viajante.`);
        } catch {
          toast(`Código da viagem: ${code}`);
        }
      }
    }
    else if (a === 'toggle-gps') {
      if (gpsWatchId !== null || simTimer) {
        await stopGuideGps(true);
      } else {
        await startGuideGps();
      }
    }
    else if (a === 'simulate-route') {
      await startSimRoute();
    }
    else if (a === 'chat-tab') {
      chatTab = b.dataset.tab === 'private' ? 'private' : 'group';
      document.querySelectorAll('.chat-tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === chatTab);
      });
      const privBar = document.querySelector('#chat-private-bar');
      if (privBar) privBar.hidden = chatTab !== 'private';
      drawMessages();
    }
    else if (a === 'clear-chat-photo') {
      chatPhotoDraft = '';
      updateChatPhotoPreview();
    }
    else if (a === 'view-chat-photo') {
      const src = b.getAttribute('src');
      if (src) {
        open(`<img src="${src}" alt="Foto do bate-papo" style="width:100%;border-radius:12px;display:block;">`);
      }
    }
    else if (a === 'quick-traveler-msg') {
      const msg = b.dataset.msg;
      if (msg && activeId) {
        await api('/trips/' + activeId + '/traveler-message', 'POST', { text: msg, channel: chatTab });
        toast(chatTab === 'private' ? 'Mensagem privada enviada ao guia!' : 'Mensagem enviada no chat do grupo!');
        await sync();
      }
    }
    else if (a === 'plans-nav' || a === 'plans') {
      createAccountView('register', 1);
    }
    else if (a === 'guide') await guide();
    else if (a === 'register-guide') createAccountView('register', 1);
    else if (a === 'tab-register') createAccountView('register', 1);
    else if (a === 'tab-login') createAccountView('login', 1);
    else if (a === 'select-plan') {
      selectedPlan = b.dataset.plan === 'annual' ? 'annual' : 'monthly';
      createAccountView('register', 2);
    }
    else if (a === 'back-to-plans') {
      createAccountView('register', 1);
    }
    else if (a === 'company-profile') companyProfileModal();
    else if (a === 'subscribe') subscribeModal();
    else if (a === 'confirm-subscribe') {
      const planId = me.guide?.plan_type === 'annual' ? 'annual' : 'monthly';
      const billing = await startGooglePlayPurchase(planId);
      const res = await api('/guide/subscription', 'POST', {
        planType: planId,
        purchaseToken: billing.purchaseToken
      });
      toast(res.message || 'Plano Pro ativado!');
      close();
      await refreshMe();
      await guide();
    }
    else if (a === 'clear-logo') {
      tempLogo = '';
      const container = document.querySelector('#logo-picker-content');
      if (container) {
        container.innerHTML = `
          <div class="logo-picker-icon">🏢</div>
          <span class="logo-picker-text">Clique para carregar a logo da sua empresa</span>
          <span class="logo-picker-sub">Formatos PNG, JPG ou SVG recomendados</span>
        `;
      }
    }
    else if (a === 'remove-photo') {
      const idx = Number(b.dataset.index);
      tempPhotos[idx] = '';
      const container = document.querySelector('#trip-photos-container');
      if (container) {
        container.innerHTML = renderTripPhotoSlots();
        setupTripPhotoEvents();
      }
    }
    else if (a === 'add-stop-row') {
      syncTempStopsFromDOM();
      tempStops.push({ label: '', minutes: 20 });
      const cont = document.querySelector('#stops-builder-container');
      if (cont) cont.innerHTML = renderStopsBuilder();
    }
    else if (a === 'remove-stop-row') {
      syncTempStopsFromDOM();
      const idx = Number(b.dataset.idx);
      tempStops.splice(idx, 1);
      const cont = document.querySelector('#stops-builder-container');
      if (cont) cont.innerHTML = renderStopsBuilder();
    }
    else if (a === 'toggle-live-status') {
      const tid = b.dataset.id;
      const next = b.dataset.next || 'ongoing';
      await api(`/trips/${tid}/status`, 'PATCH', { trip_status: next });
      toast(next === 'ongoing' ? 'Viagem marcada como Acontecendo Agora!' : 'Status ao vivo pausado.');
      await guide();
    }
    else if (a === 'quick-start-stop') {
      const tid = b.dataset.tripId || activeId;
      const label = b.dataset.label || 'Parada programada';
      const minutes = Math.max(1, Number(b.dataset.minutes) || 20);
      await api(`/trips/${tid}/stop`, 'POST', { label, seconds: minutes * 60 });
      toast(`Parada "${label}" (${minutes} min) iniciada para o grupo!`);
      await sync();
    }
    else if (a === 'traveler') await traveler();
    else if (a === 'tab-guide-groups') { guideTab = 'groups'; await guide(); }
    else if (a === 'tab-guide-showcase') { guideTab = 'showcase'; await guide(); }
    else if (a === 'tab-guide-clients') { guideTab = 'clients'; await guide(); }
    else if (a === 'new-client') clientModal({});
    else if (a === 'edit-client') {
      const found = clients.find(c => c.id === b.dataset.id);
      clientModal(found || {});
    }
    else if (a === 'delete-client') {
      const cid = b.dataset.id;
      const cname = b.dataset.name || 'este cliente';
      if (confirm(`Remover "${cname}" da sua carteira de clientes?`)) {
        await api('/clients/' + cid, 'DELETE');
        toast(`"${cname}" foi removido da carteira.`);
        await loadClients();
        const cont = document.querySelector('#clients-container');
        if (cont) cont.innerHTML = renderClientsCards();
        else await guide();
      }
    }
    else if (a === 'pull-clients') {
      if (!clients.length) await loadClients();
      modalPullClients(b.dataset.tripId || activeId);
    }
    else if (a === 'new-sold-trip') tripForm({}, 'sold');
    else if (a === 'new-showcase-trip') tripForm({}, 'showcase');
    else if (a === 'filter-presence') {
      presenceFilter = b.dataset.filter || 'all';
      document.querySelectorAll('.presence-filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === presenceFilter);
      });
      drawPeople();
    }
    else if (a === 'new-trip') tripForm();
    else if (a === 'edit-trip') {
      const found = trips.find(t => t.id === b.dataset.id) || state?.trip;
      tripForm(found, b.dataset.type || found?.trip_type);
    }
    else if (a === 'join') join(b.dataset.id);
    else if (a === 'manage') await manage(b.dataset.id);
    else if (a === 'share-group-wa') {
      const tripId = b.dataset.id || activeId;
      const targetTrip = trips.find(t => t.id === tripId) || state?.trip || {};
      const company = me.guide?.company_name || 'Nossa Agência';
      const link = `${location.origin}/?trip=${tripId}`;
      const msg = `🚌 *Informações da Viagem - ${targetTrip.title || targetTrip.destination || 'Excursão'}*\n\nOlá pessoal! Aqui é da *${company}*.\nNosso painel de bordo já está disponível! Acesse o link abaixo para acompanhar Origem e Destino, paradas, cronômetro com alerta sonoro/vibração e confirmar presença:\n\n👉 ${link}`;
      const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`;

      open(`
        <h2>📲 Enviar no Grupo do WhatsApp</h2>
        <p>Compartilhe o link do painel de bordo com todos os passageiros da viagem.</p>
        <div class="notice">
          <strong>Mensagem formatada:</strong><br>
          <span style="font-size:12px;white-space:pre-wrap;">${e(msg)}</span>
        </div>
        <div style="display:flex;gap:10px;margin-top:15px;flex-wrap:wrap;">
          <a href="${waUrl}" target="_blank" class="button btn-whatsapp" style="text-decoration:none;">Abrir WhatsApp e Enviar ↗</a>
          <button class="button outline" data-action="copy-text" data-text="${e(msg)}">Copiar Mensagem</button>
        </div>
      `);
    }
    else if (a === 'person-wa') {
      const pid = b.dataset.id;
      const pname = b.dataset.name || 'passageiro';
      const pphone = b.dataset.phone || '';
      const v = await api('/trips/' + activeId + '/access', 'POST', { id: pid });
      const link = location.origin + '/?access=' + v.token;
      const company = me.guide?.company_name || 'Nossa Agência';
      const dest = state?.trip?.destination || 'Nossa Viagem';
      const msg = `Olá, *${pname}*! 👋\n\nAqui é da *${company}*. Seu acesso exclusivo ao painel da viagem para *${dest}* está pronto:\n\n👉 ${link}\n\nPor ele você acompanha as paradas, cronômetro com aviso sonoro/vibração e confirma seu retorno ao ônibus! Boa viagem! 🚌✨`;

      const cleanPhone = pphone.replace(/\D/g, '');
      const phoneParam = cleanPhone.length >= 10 ? (cleanPhone.startsWith('55') ? cleanPhone : '55' + cleanPhone) : '';
      const waUrl = phoneParam
        ? `https://api.whatsapp.com/send?phone=${phoneParam}&text=${encodeURIComponent(msg)}`
        : `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`;

      open(`
        <h2>📲 Enviar Acesso para ${e(pname)}</h2>
        <p>Envie este link exclusivo no WhatsApp de <b>${e(pname)}</b>.</p>
        <div class="notice">
          <strong>Mensagem pronta:</strong><br>
          <span style="font-size:12px;white-space:pre-wrap;">${e(msg)}</span>
        </div>
        <div style="display:flex;gap:10px;margin-top:15px;flex-wrap:wrap;">
          <a href="${waUrl}" target="_blank" class="button btn-whatsapp" style="text-decoration:none;">
            ${phoneParam ? 'Enviar no WhatsApp Direto ↗' : 'Abrir WhatsApp e Escolher Contato ↗'}
          </a>
          <button class="button outline" data-action="copy-text" data-text="${e(msg)}">Copiar Mensagem</button>
        </div>
      `);
    }
    else if (a === 'copy-text') {
      const txt = b.dataset.text;
      try {
        await navigator.clipboard.writeText(txt);
        toast('Mensagem copiada!');
      } catch {
        toast('Selecione e copie o texto acima.');
      }
    }
    else if (a === 'batch-add-people') {
      open(`
        <h2>📋 Colar Lista de Passageiros</h2>
        <p>Cole a lista de passageiros (um por linha). Se tiver telefone, separe por vírgula ou traço:</p>
        <form id="batch-person-form">
          <label for="batchText">Lista (Exemplo: João Silva - 11999998888)</label>
          <textarea id="batchText" name="batchText" rows="10" placeholder="Ana Paula Ferreira&#10;Carlos Eduardo Souza, 11988887777" style="font-family:monospace;font-size:13px;" required></textarea>
          ${button('submit', 'Cadastrar todos na viagem ↗')}
        </form>
      `);
    }
    else if (a === 'remove-person') {
      const pid = b.dataset.id;
      const pname = b.dataset.name || 'este participante';
      if (confirm(`Remover ${pname} da lista de participantes desta viagem?`)) {
        await api('/trips/' + activeId + '/participants', 'DELETE', { id: pid });
        toast(`${pname} foi removido da viagem.`);
        await sync();
      }
    }
    else if (a === 'logout') {
      await api('/logout', 'POST', {});
      await refreshMe();
      await Promise.all([loadTrips(), loadOngoingTrips()]);
      home();
    }
    else if (a === 'sound') {
      await enableAlerts();
    }
    else if (a === 'copy') {
      const v = document.querySelector('#invite-link');
      try {
        await navigator.clipboard.writeText(v.value);
        toast('Link copiado.');
      } catch {
        v.select();
        toast('Selecione e copie o link acima.');
      }
    }
    else if (a === 'cancel-stop') {
      await api('/trips/' + activeId + '/stop', 'POST', { cancel: true });
      await sync();
    }
    else if (a === 'return') {
      await api('/trips/' + activeId + '/presence', 'POST', { id: me.participant.id, present: true });
      vibrateDevice([180]);
      toast('Presença confirmada! O guia já sabe que você está no ônibus.');
      await sync();
    }
    else if (a === 'presence') {
      await api('/trips/' + activeId + '/presence', 'POST', { id: b.dataset.id, present: b.dataset.present === '1' });
      await sync();
    }
    else if (a === 'add-person') {
      open(`
        <h2>Cadastrar participante</h2>
        <p>Inclua uma pessoa na lista do guia.</p>
        <form id="person-form">
          <label for="name">Nome</label>
          <input id="name" name="name" maxlength="100" required>
          <label for="phone">Telefone (opcional)</label>
          <input id="phone" name="phone" type="tel" maxlength="30">
          ${button('submit', 'Cadastrar participante ↗')}
        </form>
      `);
    }
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const form = ev.target;
  const b = form.querySelector('button[type="submit"],button[data-action="submit"]');
  const data = Object.fromEntries(new FormData(form));
  if (b) b.disabled = true;

  try {
    if (form.id === 'register-form') {
      data.logoData = tempLogo;
      const billing = await startGooglePlayPurchase(data.planType || selectedPlan);
      if (billing.purchaseToken) data.purchaseToken = billing.purchaseToken;
      await api('/register', 'POST', data);
      close();
      toast(billing.viaPlayBilling
        ? 'Assinatura Google Play confirmada e conta criada com sucesso!'
        : 'Conta criada com sucesso! 7 dias grátis ativados.');
      await refreshMe();
      await guide();
    }
    else if (form.id === 'login-form') {
      await api('/login', 'POST', data);
      close();
      toast('Bem-vindo de volta!');
      await refreshMe();
      await guide();
    }
    else if (form.id === 'company-profile-form') {
      data.logoData = tempLogo;
      await api('/guide/profile', 'PATCH', data);
      close();
      toast('Dados da empresa atualizados!');
      await refreshMe();
      await guide();
    }
    else if (form.id === 'trip-form') {
      syncTempStopsFromDOM();
      data.published = form.elements.published.checked;
      data.photos = tempPhotos.filter(p => Boolean(p));
      data.stops_plan = tempStops.filter(s => s.label && s.label.trim());
      data.trip_type = form.dataset.tripType || (data.published ? 'showcase' : 'group');
      const isNew = !form.dataset.id;
      const res = await api('/trips' + (form.dataset.id ? '/' + form.dataset.id : ''), form.dataset.id ? 'PATCH' : 'POST', data);
      close();
      toast('Viagem salva com sucesso!');
      await Promise.all([loadTrips(), loadOngoingTrips()]);
      if (isNew && data.trip_type === 'group') {
        await manage(res.id);
        toast('Viagem cadastrada! Agora adicione os passageiros ou inicie uma parada.');
      } else if (view === 'manage' && activeId) {
        await sync();
      } else {
        guideTab = data.trip_type === 'group' ? 'groups' : 'showcase';
        await guide();
      }
    }
    else if (form.id === 'batch-person-form') {
      const res = await api('/trips/' + activeId + '/participants', 'POST', { batchText: data.batchText });
      close();
      toast(`${res.count || 'Vários'} passageiros cadastrados!`);
      await sync();
    }
    else if (form.id === 'join-form') {
      data.tripId = form.dataset.id;
      await api('/join', 'POST', data);
      close();
      await refreshMe();
      await traveler();
    }
    else if (form.id === 'stop-form') {
      await api('/trips/' + activeId + '/stop', 'POST', {
        label: data.label,
        seconds: Number(data.minutes) * 60 + Number(data.seconds)
      });
      toast('Parada iniciada! Contagem e alertas enviados para o grupo.');
      await sync();
    }
    else if (form.id === 'chat-form') {
      const text = (data.text || '').trim();
      if (!text && !chatPhotoDraft) {
        toast('Escreva uma mensagem ou escolha uma foto.');
        return;
      }
      if (view === 'manage') {
        if (chatTab === 'private' && !privateTargetId) {
          toast('Selecione um viajante para conversar no privado.');
          return;
        }
        await api('/trips/' + activeId + '/messages', 'POST', {
          text,
          channel: chatTab,
          participantId: chatTab === 'private' ? privateTargetId : '',
          photoData: chatPhotoDraft
        });
      } else {
        await api('/trips/' + activeId + '/traveler-message', 'POST', {
          text,
          channel: chatTab,
          photoData: chatPhotoDraft
        });
      }
      form.reset();
      chatPhotoDraft = '';
      updateChatPhotoPreview();
      await sync();
    }
    else if (form.id === 'message-form') {
      await api('/trips/' + activeId + '/messages', 'POST', { text: data.text });
      form.reset();
      toast('Aviso enviado.');
      await sync();
    }
    else if (form.id === 'traveler-message-form') {
      await api('/trips/' + activeId + '/traveler-message', 'POST', { text: data.text });
      form.reset();
      toast('Recado enviado ao guia!');
      await sync();
    }
    else if (form.id === 'traveler-connect-form') {
      await api('/traveler/connect', 'POST', data);
      toast('Conectado ao guia com sucesso!');
      await refreshMe();
      await traveler();
    }
    else if (form.id === 'person-form') {
      await api('/trips/' + activeId + '/participants', 'POST', data);
      close();
      toast('Participante cadastrado.');
      await sync();
    }
    else if (form.id === 'client-form') {
      const cid = form.dataset.id;
      if (cid) {
        await api('/clients/' + cid, 'PATCH', data);
        toast('Dados do cliente atualizados!');
      } else {
        await api('/clients', 'POST', data);
        toast('Cliente adicionado à sua carteira!');
      }
      close();
      await loadClients();
      if (view === 'guide' && guideTab === 'clients') {
        const cont = document.querySelector('#clients-container');
        if (cont) cont.innerHTML = renderClientsCards();
        else await guide();
      }
    }
    else if (form.id === 'pull-clients-form') {
      const tripId = form.dataset.tripId || activeId;
      const checkedBoxes = Array.from(form.querySelectorAll('input[name="clientId"]:checked:not(:disabled)'));
      const clientIds = checkedBoxes.map(cb => cb.value);
      if (!clientIds.length) {
        toast('Nenhum novo cliente selecionado.');
        return;
      }
      const res = await api(`/trips/${tripId}/import-clients`, 'POST', { clientIds });
      close();
      toast(`${res.count || clientIds.length} passageiro(s) adicionados à viagem!`);
      await sync();
    }
  } catch (err) {
    toast(err.message);
  } finally {
    if (b) b.disabled = false;
  }
});

document.addEventListener('change', ev => {
  if (ev.target.id === 'private-target-select') {
    privateTargetId = ev.target.value;
    drawMessages();
  }
  if (ev.target.id === 'chat-photo-input') {
    const file = ev.target.files?.[0];
    if (file) {
      processImage(file, 700, 0.8, compressed => {
        chatPhotoDraft = compressed;
        updateChatPhotoPreview();
      });
    }
    ev.target.value = '';
  }
});

document.addEventListener('input', ev => {
  if (ev.target.id === 'client-search-input') {
    clientSearch = ev.target.value.toLowerCase();
    const cont = document.querySelector('#clients-container');
    if (cont) cont.innerHTML = renderClientsCards();
  }
  if (ev.target.id === 'future-search-input') {
    futureSearch = ev.target.value;
    const grid = document.querySelector('#future-trips-grid');
    if (grid) grid.innerHTML = renderFutureCards();
  }
});

setInterval(sync, 2500);
setInterval(tick, 250);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) sync();
});

(async () => {
  try {
    setupPlayStoreBar();
    await refreshMe();
    const params = new URLSearchParams(location.search);
    const access = params.get('access');
    if (access) {
      await api('/access', 'POST', { token: access });
      history.replaceState({}, '', location.pathname);
      await refreshMe();
    }
    const agencyParam = params.get('agencia') || params.get('agency');
    if (agencyParam) {
      await loadAgencyBySlug(agencyParam);
    } else {
      await Promise.all([loadTrips(), loadOngoingTrips()]);
    }
    if (me.role === 'guest') {
      await traveler();
    } else {
      home();
      const id = params.get('trip');
      if (id && trips.some(t => t.id === id)) join(id);
    }
  } catch (err) {
    app.innerHTML = '<div class="empty"><h2>Não foi possível conectar.</h2><p>Confira se o servidor GuiaUp está em execução e recarregue a página.</p></div>';
  }
})();
