import { createServer } from 'http';
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'yaml';
import { Tracker } from '../utils/tracker.js';
import {
  getPortalDefinition,
  getPortals,
  normalizeUserId
} from '../utils/portal-sessions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '../..');
const publicDir = path.join(__dirname, 'public');
const port = Number(process.env.JOB_AUTOPILOT_UI_PORT || 4177);
const configPath = path.join(projectRoot, 'config/config.yaml');
const uploadedCvDir = path.join(projectRoot, 'data/cv');
const authUsersPath = path.join(projectRoot, 'data/ui-users.json');
const defaultUserId = process.env.JOB_AUTOPILOT_USER || 'default';
const allowedPlatforms = new Set(['all', 'linkedin', 'indeed', 'computrabajo', 'multitrabajo']);
const allowedModes = new Set(['semi', 'automatic']);
const allowedCommands = new Set(['search', 'apply', 'stats', 'login']);

let currentRun = null;
const sessions = new Map();

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  response.end(body);
}

function sendText(response, statusCode, body, contentType = 'text/plain; charset=utf-8') {
  response.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body)
  });
  response.end(body);
}

function sanitizeConfig(config) {
  const clone = structuredClone(config);
  delete clone.secrets;
  return clone;
}

function readConfig() {
  return yaml.parse(fs.readFileSync(configPath, 'utf8'));
}

function writeConfig(config) {
  fs.writeFileSync(configPath, yaml.stringify(config), 'utf8');
}

function readUsers() {
  if (!fs.existsSync(authUsersPath)) return {};

  try {
    return JSON.parse(fs.readFileSync(authUsersPath, 'utf8'));
  } catch {
    return {};
  }
}

function writeUsers(users) {
  fs.mkdirSync(path.dirname(authUsersPath), { recursive: true });
  fs.writeFileSync(authUsersPath, JSON.stringify(users, null, 2), 'utf8');
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function getCookie(request, name) {
  const raw = request.headers.cookie || '';
  const cookies = Object.fromEntries(raw.split(';').map(part => {
    const [key, ...valueParts] = part.trim().split('=');
    return [key, decodeURIComponent(valueParts.join('='))];
  }).filter(([key]) => key));
  return cookies[name];
}

function setSessionCookie(response, token) {
  response.setHeader('Set-Cookie', `ja_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
}

function clearSessionCookie(response) {
  response.setHeader('Set-Cookie', 'ja_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    userId: user.userId,
    username: user.username,
    createdAt: new Date().toISOString()
  });
  return token;
}

function getSessionUser(request) {
  const token = getCookie(request, 'ja_session');
  if (!token) return null;
  return sessions.get(token) || null;
}

function loginOrCreateUser(username, password) {
  const trimmedUsername = String(username || '').trim();
  const normalizedPassword = String(password || '');
  if (trimmedUsername.length < 3) throw new Error('El usuario debe tener al menos 3 caracteres');
  if (normalizedPassword.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres');

  const users = readUsers();
  const userId = normalizeUserId(trimmedUsername);
  const existing = users[userId];

  if (existing) {
    const passwordHash = hashPassword(normalizedPassword, existing.salt);
    if (passwordHash !== existing.passwordHash) {
      const error = new Error('Usuario o contraseña incorrectos');
      error.statusCode = 401;
      throw error;
    }
    return { userId, username: existing.username };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  users[userId] = {
    userId,
    username: trimmedUsername,
    salt,
    passwordHash: hashPassword(normalizedPassword, salt),
    createdAt: new Date().toISOString()
  };
  writeUsers(users);
  return { userId, username: trimmedUsername };
}

function parseRequestBody(request, { maxBytes = 1024 * 64 } = {}) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => {
      body += chunk;
      if (body.length > maxBytes) {
        reject(new Error('Request body too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function profilePayloadFromConfig(config) {
  const profile = config.profile || {};
  const screeningProfile = config.screening_profile || {};
  const availability = screeningProfile.availability || {};
  const compensation = screeningProfile.compensation || {};
  const authorization = screeningProfile.authorization || {};
  const experience = screeningProfile.experience || {};
  const certifications = screeningProfile.certifications || {};
  const identity = screeningProfile.identity || screeningProfile.personal || {};

  return {
    profile: {
      name: profile.name || '',
      email: profile.email || '',
      phone: profile.phone || '',
      location: profile.location || screeningProfile.location?.remote_from || '',
      linkedinUrl: profile.linkedin_url || ''
    },
    cv: {
      spanish: config.cv?.spanish || '',
      english: config.cv?.english || ''
    },
    screeningProfile: {
      expectedSalary: compensation.expected_monthly_usd || '',
      minimumSalary: compensation.minimum_monthly_usd || '',
      negotiableSalary: compensation.negotiable_answer || '',
      fullTime: availability.full_time || '',
      adaptToAnySchedule: availability.adapt_to_any_schedule || '',
      immediate: availability.immediate || '',
      authorizedEcuador: authorization.authorized_ecuador || '',
      hasVisa: authorization.has_visa || '',
      canRelocateWithVisaSupport: authorization.can_relocate_if_company_supports_visa || '',
      defaultYears: experience.default_years || '',
      role: experience.role || '',
      scope: experience.scope || '',
      aiCertification: certifications.ai_development || '',
      nationalId: identity.national_id || identity.identity_document || identity.document_number || identity.cedula || ''
    }
  };
}

function assignIfPresent(target, key, value) {
  if (value === undefined) return;
  target[key] = String(value);
}

function sanitizeUploadedFileName(fileName, fallbackName) {
  const safeName = path.basename(String(fileName || fallbackName || 'cv.pdf'))
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;
}

function saveUploadedCv(filePayload, fallbackName) {
  if (!filePayload?.contentBase64) return null;

  const fileName = sanitizeUploadedFileName(filePayload.name, fallbackName);
  const targetPath = path.join(uploadedCvDir, fileName);
  fs.mkdirSync(uploadedCvDir, { recursive: true });
  fs.writeFileSync(targetPath, Buffer.from(filePayload.contentBase64, 'base64'));
  return targetPath.replace(/\\/g, '/');
}

function updateProfileConfig(config, payload) {
  config.profile ||= {};
  config.cv ||= {};
  config.default_answers ||= {};
  config.screening_profile ||= {};
  config.screening_profile.location ||= {};
  config.screening_profile.compensation ||= {};
  config.screening_profile.availability ||= {};
  config.screening_profile.authorization ||= {};
  config.screening_profile.experience ||= {};
  config.screening_profile.certifications ||= {};
  config.screening_profile.cv_strategy ||= {};
  config.screening_profile.identity ||= {};

  const profile = payload.profile || {};
  assignIfPresent(config.profile, 'name', profile.name);
  assignIfPresent(config.profile, 'email', profile.email);
  assignIfPresent(config.profile, 'phone', profile.phone);
  assignIfPresent(config.profile, 'location', profile.location);
  assignIfPresent(config.profile, 'linkedin_url', profile.linkedinUrl);

  if (profile.location !== undefined) {
    config.screening_profile.location.remote_from = String(profile.location || '');
    config.screening_profile.location.city = String(profile.location || '').split(',')[0]?.trim() || config.screening_profile.location.city || '';
  }

  const screeningProfile = payload.screeningProfile || {};
  assignIfPresent(config.screening_profile.compensation, 'expected_monthly_usd', screeningProfile.expectedSalary);
  assignIfPresent(config.screening_profile.compensation, 'minimum_monthly_usd', screeningProfile.minimumSalary);
  assignIfPresent(config.screening_profile.compensation, 'negotiable_answer', screeningProfile.negotiableSalary);
  assignIfPresent(config.screening_profile.availability, 'full_time', screeningProfile.fullTime);
  assignIfPresent(config.screening_profile.availability, 'adapt_to_any_schedule', screeningProfile.adaptToAnySchedule);
  assignIfPresent(config.screening_profile.availability, 'immediate', screeningProfile.immediate);
  assignIfPresent(config.screening_profile.authorization, 'authorized_ecuador', screeningProfile.authorizedEcuador);
  assignIfPresent(config.screening_profile.authorization, 'has_visa', screeningProfile.hasVisa);
  assignIfPresent(config.screening_profile.authorization, 'can_relocate_if_company_supports_visa', screeningProfile.canRelocateWithVisaSupport);
  assignIfPresent(config.screening_profile.experience, 'default_years', screeningProfile.defaultYears);
  assignIfPresent(config.screening_profile.experience, 'freelancer_years', screeningProfile.defaultYears);
  assignIfPresent(config.screening_profile.experience, 'role', screeningProfile.role);
  assignIfPresent(config.screening_profile.experience, 'scope', screeningProfile.scope);
  assignIfPresent(config.screening_profile.certifications, 'ai_development', screeningProfile.aiCertification);
  assignIfPresent(config.screening_profile.identity, 'national_id', screeningProfile.nationalId);

  const cvSpanishPath = saveUploadedCv(payload.cv?.spanishFile, 'cv-espanol.pdf');
  const cvEnglishPath = saveUploadedCv(payload.cv?.englishFile, 'cv-english.pdf');
  if (cvSpanishPath) config.cv.spanish = cvSpanishPath;
  if (cvEnglishPath) {
    config.cv.english = cvEnglishPath;
    config.screening_profile.cv_strategy.english_cv_filename = path.basename(cvEnglishPath);
    config.screening_profile.cv_strategy.english_cv_folder = path.dirname(cvEnglishPath).replace(/\\/g, '/');
  }

  return config;
}

function getStats() {
  const tracker = new Tracker();
  return tracker.getStats();
}

function isValidRecentApplication(row) {
  const date = row[0] || '';
  const platform = (row[1] || '').toLowerCase();
  const company = row[2] || '';
  const title = row[3] || '';
  const status = row[5] || '';
  const normalizedTitle = title.toLowerCase();

  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date)) return false;
  if (!['linkedin', 'indeed', 'computrabajo', 'multitrabajo'].includes(platform)) return false;
  if (!title.trim() || !status.trim()) return false;

  if (platform === 'linkedin' && company.toLowerCase() === 'unknown') return false;
  if (
    normalizedTitle.includes('mira una comparaci') ||
    normalizedTitle.includes('mira empleos donde figuras') ||
    normalizedTitle.includes('mejores solicitantes')
  ) {
    return false;
  }

  return true;
}

function compactText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function simplifyJobTitle(title) {
  let cleaned = compactText(title).replace(/\s+with verification$/i, '');
  const repeated = cleaned.match(/^(.+?)\s+\1$/i);
  if (repeated) {
    cleaned = repeated[1].trim();
  }
  return cleaned;
}

function normalizeRecentStatus(row) {
  const platform = compactText(row[1]).toLowerCase();
  const status = compactText(row[5]).toLowerCase();
  const notes = compactText(row[7]).toLowerCase();

  if (platform === 'linkedin' && status === 'applied' && !notes.includes('confirmed by linkedin:')) {
    return 'unverified';
  }

  return compactText(row[5]);
}

function getRecentApplications() {
  const tracker = new Tracker();
  return tracker.getRecent(100)
    .filter(isValidRecentApplication)
    .slice(-8)
    .map(row => ({
      date: compactText(row[0]),
      platform: compactText(row[1]),
      company: compactText(row[2]),
      title: simplifyJobTitle(row[3]),
      url: compactText(row[4]),
      status: normalizeRecentStatus(row),
      cv: compactText(row[6]),
      notes: compactText(row[7]),
      error: row[8]
    }))
    .reverse();
}

function clearApplicationsHistory() {
  const tracker = new Tracker();
  const csvPath = tracker.csvPath;
  const header = 'date,platform,company,job_title,job_url,status,cv_used,notes,error_message\n';
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(tracker.dataDir, `applications.backup-${timestamp}.csv`);

  if (fs.existsSync(csvPath)) {
    fs.copyFileSync(csvPath, backupPath);
  }

  fs.writeFileSync(csvPath, header, 'utf8');
  return path.relative(projectRoot, backupPath);
}

function createRun(command, options = {}) {
  if (!allowedCommands.has(command)) {
    throw new Error(`Unsupported command: ${command}`);
  }

  const args = ['src/index.js', command];
  const userId = normalizeUserId(options.user || defaultUserId);

  if (command === 'search') {
    const platform = allowedPlatforms.has(options.platform) ? options.platform : 'all';
    args.push('--platform', platform, '--user', userId, '--save');
  }

  if (command === 'apply') {
    const platform = allowedPlatforms.has(options.platform) ? options.platform : 'all';
    const mode = allowedModes.has(options.mode) ? options.mode : 'semi';
    const limit = Number.isInteger(Number(options.limit)) ? Math.max(1, Math.min(Number(options.limit), 50)) : 1;

    args.push('--platform', platform, '--mode', mode, '--limit', String(limit), '--user', userId);
  }

  if (command === 'login') {
    const platform = portalDefinitions.some(portal => portal.id === options.platform) ? options.platform : 'linkedin';
    const portal = portalDefinitions.find(candidate => candidate.id === platform);
    if (!portal?.loginSupported) {
      throw new Error(`Login asistido todavía no está disponible para ${platform}`);
    }

    args.push('--platform', platform, '--user', userId);
  }

  const run = {
    id: `${Date.now()}`,
    command,
    args: args.slice(1),
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exitCode: null,
    logs: []
  };

  const child = spawn(process.execPath, args, {
    cwd: projectRoot,
    env: process.env,
    shell: false
  });

  run.child = child;

  const pushLog = (stream, chunk) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      run.logs.push({
        at: new Date().toISOString(),
        stream,
        line
      });
    }

    if (run.logs.length > 1000) {
      run.logs.splice(0, run.logs.length - 1000);
    }
  };

  child.stdout.on('data', chunk => pushLog('stdout', chunk));
  child.stderr.on('data', chunk => pushLog('stderr', chunk));
  child.on('error', error => {
    run.status = 'failed';
    run.finishedAt = new Date().toISOString();
    run.logs.push({ at: run.finishedAt, stream: 'stderr', line: error.message });
  });
  child.on('close', code => {
    run.status = code === 0 ? 'completed' : 'failed';
    run.exitCode = code;
    run.finishedAt = new Date().toISOString();
    delete run.child;
  });

  return run;
}

function serializeRun(run) {
  if (!run) return null;
  const { child, ...safeRun } = run;
  return safeRun;
}

function serveStatic(request, response) {
  const rawPath = new URL(request.url, `http://${request.headers.host}`).pathname;
  const relativePath = rawPath === '/' ? 'index.html' : rawPath.slice(1);
  const filePath = path.resolve(publicDir, relativePath);

  if (!filePath.startsWith(publicDir)) {
    return sendText(response, 403, 'Forbidden');
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return sendText(response, 404, 'Not found');
  }

  const ext = path.extname(filePath);
  const contentType = ext === '.html'
    ? 'text/html; charset=utf-8'
    : ext === '.css'
      ? 'text/css; charset=utf-8'
      : ext === '.js'
        ? 'text/javascript; charset=utf-8'
        : 'application/octet-stream';

  sendText(response, 200, fs.readFileSync(filePath), contentType);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    console.log(`[DEBUG] ${request.method} ${url.pathname} bodySize=${request.headers['content-length']}`);

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(response, 200, { ok: true, currentRun: serializeRun(currentRun) });
    }

    if (request.method === 'GET' && url.pathname === '/api/auth/me') {
      const user = getSessionUser(request);
      return sendJson(response, 200, { authenticated: !!user, user });
    }

    if (request.method === 'POST' && url.pathname === '/api/auth/login') {
      const body = await parseRequestBody(request);
      const user = loginOrCreateUser(body.username, body.password);
      const token = createSession(user);
      setSessionCookie(response, token);
      return sendJson(response, 200, { authenticated: true, user });
    }

    if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
      const token = getCookie(request, 'ja_session');
      if (token) sessions.delete(token);
      clearSessionCookie(response);
      return sendJson(response, 200, { authenticated: false });
    }

    const user = getSessionUser(request);
    if (url.pathname.startsWith('/api/') && !user) {
      return sendJson(response, 401, { error: 'Tenés que iniciar sesión en Job Autopilot primero' });
    }

    if (request.method === 'GET' && url.pathname === '/api/config') {
      return sendJson(response, 200, sanitizeConfig(readConfig()));
    }

    if (request.method === 'GET' && url.pathname === '/api/profile') {
      return sendJson(response, 200, profilePayloadFromConfig(readConfig()));
    }

    if (request.method === 'GET' && url.pathname === '/api/portals') {
      return sendJson(response, 200, {
        userId: user.userId,
        portals: getPortals(projectRoot, user.userId)
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/profile') {
      if (currentRun?.status === 'running') {
        return sendJson(response, 409, { error: 'No se puede modificar el perfil mientras hay una tarea corriendo' });
      }

      const body = await parseRequestBody(request, { maxBytes: 1024 * 1024 * 20 });
      const config = updateProfileConfig(readConfig(), body);
      writeConfig(config);
      return sendJson(response, 200, {
        ok: true,
        profile: profilePayloadFromConfig(config)
      });
    }

    if (request.method === 'GET' && url.pathname === '/api/stats') {
      return sendJson(response, 200, {
        stats: getStats(),
        recent: getRecentApplications()
      });
    }

    if (request.method === 'GET' && url.pathname === '/api/run') {
      return sendJson(response, 200, { run: serializeRun(currentRun) });
    }

    if (request.method === 'POST' && url.pathname === '/api/run') {
      const running = currentRun?.status === 'running';
      if (running) {
        return sendJson(response, 409, { error: 'Ya hay una tarea corriendo', run: serializeRun(currentRun) });
      }

      const body = await parseRequestBody(request);
      currentRun = createRun(body.command, { ...body, user: user.userId });
      return sendJson(response, 202, { run: serializeRun(currentRun) });
    }

    if (request.method === 'POST' && url.pathname === '/api/stop') {
      if (currentRun?.status === 'running' && currentRun.child) {
        currentRun.child.kill('SIGTERM');
        currentRun.status = 'stopping';
        return sendJson(response, 202, { run: serializeRun(currentRun) });
      }

      return sendJson(response, 409, { error: 'No hay tarea activa para detener' });
    }

    if (request.method === 'POST' && url.pathname === '/api/applications/clear') {
      if (currentRun?.status === 'running') {
        return sendJson(response, 409, { error: 'No se puede limpiar el historial mientras hay una tarea corriendo' });
      }

      const backup = clearApplicationsHistory();
      return sendJson(response, 200, {
        ok: true,
        backup,
        stats: getStats(),
        recent: getRecentApplications()
      });
    }

    if (request.method === 'GET') {
      return serveStatic(request, response);
    }

    // Debug: mostrar qué request llegó y no hizo match
    console.log(`[DEBUG] Fallback triggered: ${request.method} ${url.pathname}`);
    sendText(response, 405, `Method not allowed: ${request.method} ${url.pathname}`);
  } catch (error) {
    sendJson(response, error.statusCode || 500, { error: error.message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Job Autopilot UI listo en http://127.0.0.1:${port}`);
  console.log('No se abre navegador automaticamente. Abrilo vos cuando quieras probar.');
});
