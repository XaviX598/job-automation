const $ = (selector) => document.querySelector(selector);

const state = {
  config: null,
  run: null,
  profile: null,
  portals: [],
  user: null,
  theme: localStorage.getItem('jobAutopilotTheme') || 'dark'
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    ...options
  });

  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || `HTTP ${response.status}`);
    error.status = response.status;
    if (response.status === 401) showLogin();
    throw error;
  }

  return payload;
}

function applyTheme(theme) {
  state.theme = theme === 'light' ? 'light' : 'dark';
  document.body.dataset.theme = state.theme;
  localStorage.setItem('jobAutopilotTheme', state.theme);
  const button = $('#themeToggleBtn');
  if (button) button.textContent = state.theme === 'light' ? 'Tema oscuro' : 'Tema claro';
}

function showLogin(message = '') {
  $('#loginView')?.classList.remove('hidden');
  $('#appShell')?.classList.add('hidden');
  if (message && $('#authStatus')) $('#authStatus').textContent = message;
}

function showApp(user) {
  state.user = user;
  $('#loginView')?.classList.add('hidden');
  $('#appShell')?.classList.remove('hidden');
}

function renderConfig(config) {
  state.config = config;
  $('#healthDot').classList.add('ok');
  $('#healthText').textContent = 'UI lista';
  $('#configSummary').textContent = `headless=${config.bot?.headless} Â· viewport=${config.bot?.viewport} Â· modo=${config.application?.mode}`;
  $('#mode').value = config.application?.mode || 'semi';
}

function setValue(selector, value) {
  const element = $(selector);
  if (element) element.value = value || '';
}

function renderProfile(payload) {
  state.profile = payload;
  const profile = payload.profile || {};
  const screening = payload.screeningProfile || {};

  setValue('#profileName', profile.name);
  setValue('#profileEmail', profile.email);
  setValue('#profilePhone', profile.phone);
  setValue('#profileLocation', profile.location);
  setValue('#profileLinkedin', profile.linkedinUrl);
  setValue('#profileNationalId', screening.nationalId);
  setValue('#profileDefaultYears', screening.defaultYears);
  setValue('#profileRole', screening.role);
  setValue('#profileScope', screening.scope);
  setValue('#profileAiCertification', screening.aiCertification);
  setValue('#profileExpectedSalary', screening.expectedSalary);
  setValue('#profileMinimumSalary', screening.minimumSalary);
  setValue('#profileNegotiableSalary', screening.negotiableSalary);
  setValue('#profileFullTime', screening.fullTime);
  setValue('#profileAnySchedule', screening.adaptToAnySchedule);
  setValue('#profileImmediate', screening.immediate);
  setValue('#profileAuthorizedEcuador', screening.authorizedEcuador);
  setValue('#profileHasVisa', screening.hasVisa);
  setValue('#profileRelocate', screening.canRelocateWithVisaSupport);

  $('#cvSpanishCurrent').textContent = payload.cv?.spanish ? `Actual: ${payload.cv.spanish}` : 'Sin CV configurado';
  $('#cvEnglishCurrent').textContent = payload.cv?.english ? `Actual: ${payload.cv.english}` : 'Sin CV configurado';
}

function renderPortals(payload) {
  state.portals = payload.portals || [];
  const portalList = $('#portalList');
  if (!portalList) return;

  portalList.innerHTML = state.portals.map(portal => {
    const statusText = portal.connected ? 'Sesión iniciada' : 'Sin sesión';
    const statusClassName = portal.connected ? 'success' : 'pending';
    const action = portal.connected
      ? '<span class="connected-label">Cuenta vinculada</span>'
      : `<button class="secondary portal-login" type="button" data-portal="${escapeHtml(portal.id)}">Iniciar sesión</button>`;
    const automationNote = portal.automationUsesPortalSession
      ? 'La postulación automática usa esta sesión.'
      : 'Sesión guardada para el portal; la automatización de este portal todavía no depende de esta sesión.';

    return `
      <div class="portal-item">
        <div class="portal-main">
          <div class="portal-heading">
            <strong>${escapeHtml(portal.name)}</strong>
            <span class="pill status-${statusClassName}">${statusText}</span>
          </div>
          <p>${escapeHtml(portal.description)}</p>
          <small>${escapeHtml(automationNote)}</small>
          <small>Sesión local: ${escapeHtml(portal.sessionPath)}</small>
          ${portal.verifiedAt ? `<small>Verificada: ${escapeHtml(new Date(portal.verifiedAt).toLocaleString())}</small>` : ''}
          ${portal.lastError ? `<small class="error-text">${escapeHtml(portal.lastError)}</small>` : ''}
        </div>
        <div class="portal-actions">
          ${action}
        </div>
      </div>
    `;
  }).join('');

  portalList.querySelectorAll('[data-portal]').forEach(button => {
    button.addEventListener('click', () => startPortalLogin(button.dataset.portal).catch(alert));
  });
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve({
        name: file.name,
        type: file.type,
        contentBase64: result.includes(',') ? result.split(',').pop() : result
      });
    };
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(file);
  });
}

async function collectProfilePayload() {
  const [spanishFile, englishFile] = await Promise.all([
    readFileAsBase64($('#cvSpanish').files?.[0]),
    readFileAsBase64($('#cvEnglish').files?.[0])
  ]);

  return {
    profile: {
      name: $('#profileName').value.trim(),
      email: $('#profileEmail').value.trim(),
      phone: $('#profilePhone').value.trim(),
      location: $('#profileLocation').value.trim(),
      linkedinUrl: $('#profileLinkedin').value.trim()
    },
    cv: {
      spanishFile,
      englishFile
    },
    screeningProfile: {
      nationalId: $('#profileNationalId').value.trim(),
      defaultYears: $('#profileDefaultYears').value.trim(),
      role: $('#profileRole').value.trim(),
      scope: $('#profileScope').value.trim(),
      aiCertification: $('#profileAiCertification').value.trim(),
      expectedSalary: $('#profileExpectedSalary').value.trim(),
      minimumSalary: $('#profileMinimumSalary').value.trim(),
      negotiableSalary: $('#profileNegotiableSalary').value.trim(),
      fullTime: $('#profileFullTime').value.trim(),
      adaptToAnySchedule: $('#profileAnySchedule').value.trim(),
      immediate: $('#profileImmediate').value.trim(),
      authorizedEcuador: $('#profileAuthorizedEcuador').value.trim(),
      hasVisa: $('#profileHasVisa').value.trim(),
      canRelocateWithVisaSupport: $('#profileRelocate').value.trim()
    }
  };
}

async function saveProfile() {
  $('#profileStatus').textContent = 'Guardando perfil...';
  const payload = await collectProfilePayload();
  const response = await api('/api/profile', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

  renderProfile(response.profile);
  $('#cvSpanish').value = '';
  $('#cvEnglish').value = '';
  $('#profileStatus').textContent = 'Perfil guardado. Las próximas postulaciones usarán estos datos.';
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function formatRecentDate(value) {
  if (!value) return '-';
  const date = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleString('es-EC', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function statusLabel(status) {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'applied' || normalized === 'success') return 'Enviada';
  if (normalized === 'unverified') return 'Sin confirmar';
  if (normalized === 'pending_review' || normalized === 'pending') return 'Revision';
  if (normalized === 'failed' || normalized === 'error') return 'Error';
  return status || '-';
}

function statusClass(status) {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'applied' || normalized === 'success') return 'success';
  if (normalized === 'unverified') return 'pending';
  if (normalized === 'failed' || normalized === 'error') return 'error';
  return 'pending';
}

function renderStats(payload) {
  const { stats, recent } = payload;
  $('#stats').innerHTML = `
    <div class="metric"><span>Total</span><strong>${stats.total}</strong></div>
    <div class="metric"><span>Exitosas</span><strong>${stats.success}</strong></div>
    <div class="metric"><span>Fallidas</span><strong>${stats.failed}</strong></div>
    <div class="metric"><span>Pendientes</span><strong>${stats.pending}</strong></div>
  `;

  $('#recent').innerHTML = recent.length
    ? recent.map(item => `
      <div class="recent-item">
        <div class="recent-main">
          <strong>${escapeHtml(item.title || '-')}</strong>
          <span>${escapeHtml(item.company || '-')} - ${escapeHtml(item.platform || '-')} - ${escapeHtml(formatRecentDate(item.date))}</span>
        </div>
        <div class="recent-actions">
          <span class="pill status-${statusClass(item.status)}">${escapeHtml(statusLabel(item.status))}</span>
          ${item.url ? `<a class="recent-link" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">Abrir</a>` : ''}
        </div>
      </div>
    `).join('')
    : '<p class="muted">TodavÃ­a no hay postulaciones registradas.</p>';
}

function renderRun(run) {
  state.run = run;

  if (!run) {
    $('#runSummary').textContent = 'Sin tareas activas.';
    $('#logs').textContent = '';
    return;
  }

  $('#runSummary').textContent = `${run.command} Â· ${run.status} Â· ${run.args.join(' ')}`;
  $('#logs').textContent = run.logs
    .map(log => `[${new Date(log.at).toLocaleTimeString()}] ${log.stream}: ${log.line}`)
    .join('\n');
  $('#logs').scrollTop = $('#logs').scrollHeight;
}

async function refreshAll() {
  const [config, stats, runPayload, profilePayload, portalsPayload] = await Promise.all([
    api('/api/config'),
    api('/api/stats'),
    api('/api/run'),
    api('/api/profile'),
    api('/api/portals')
  ]);

  renderConfig(config);
  renderStats(stats);
  renderRun(runPayload.run);
  renderProfile(profilePayload);
  renderPortals(portalsPayload);
}

async function startRun(command) {
  const platform = $('#platform').value;
  const mode = $('#mode').value;
  const limit = Number($('#limit').value || 1);

  const payload = await api('/api/run', {
    method: 'POST',
    body: JSON.stringify({ command, platform, mode, limit })
  });

  renderRun(payload.run);
}

async function startPortalLogin(platform) {
  const payload = await api('/api/run', {
    method: 'POST',
    body: JSON.stringify({ command: 'login', platform })
  });

  renderRun(payload.run);
}

async function loginToApp(event) {
  event.preventDefault();
  $('#authStatus').textContent = 'Iniciando sesión...';
  const payload = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username: $('#authUsername').value.trim(),
      password: $('#authPassword').value
    })
  });

  showApp(payload.user);
  $('#authPassword').value = '';
  await refreshAll();
}

async function logoutFromApp() {
  await api('/api/auth/logout', { method: 'POST', body: '{}' });
  state.user = null;
  showLogin('Sesión cerrada.');
}

async function boot() {
  applyTheme(state.theme);
  const auth = await api('/api/auth/me');
  if (!auth.authenticated) {
    showLogin();
    return;
  }

  showApp(auth.user);
  await refreshAll();
}

async function stopRun() {
  const payload = await api('/api/stop', { method: 'POST', body: '{}' });
  renderRun(payload.run);
}

async function clearRecentApplications() {
  const confirmed = window.confirm('Esto limpia el historial visible de postulaciones y guarda un backup CSV. ¿Seguimos?');
  if (!confirmed) return;

  const payload = await api('/api/applications/clear', {
    method: 'POST',
    body: '{}'
  });

  renderStats(payload);
  alert(`Historial limpiado. Backup: ${payload.backup}`);
}

// En esta UI "Buscar" significa buscar candidatos y postularlos.
// El comando apply ya hace la busqueda interna antes de intentar enviar.
$('#searchBtn').addEventListener('click', () => startRun('apply').catch(alert));
$('#stopBtn').addEventListener('click', () => stopRun().catch(alert));
$('#refreshBtn').addEventListener('click', () => refreshAll().catch(alert));
$('#clearRecentBtn').addEventListener('click', () => clearRecentApplications().catch(alert));
$('#loginForm').addEventListener('submit', event => loginToApp(event).catch(error => {
  $('#authStatus').textContent = error.message;
}));
$('#logoutBtn').addEventListener('click', () => logoutFromApp().catch(alert));
$('#themeToggleBtn').addEventListener('click', () => applyTheme(state.theme === 'light' ? 'dark' : 'light'));
$('#saveProfileBtn').addEventListener('click', () => saveProfile().catch(error => {
  $('#profileStatus').textContent = error.message;
  alert(error);
}));

boot().catch(error => {
  $('#healthText').textContent = 'Error';
  $('#configSummary').textContent = error.message;
  showLogin(error.message);
});

setInterval(async () => {
  try {
    if (!state.user) return;
    const payload = await api('/api/run');
    renderRun(payload.run);

    if (!payload.run || payload.run.status !== 'running') {
      const [stats, portals] = await Promise.all([
        api('/api/stats'),
        api('/api/portals')
      ]);
      renderStats(stats);
      renderPortals(portals);
    }
  } catch (error) {
    console.warn(error);
  }
}, 1500);

