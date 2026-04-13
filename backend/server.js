/**
 * Job Autopilot Backend API
 * Servidor API para Oracle Cloud con Playwright
 */

import express from 'express';
import cors from 'cors';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'yaml';
import { chromium } from 'playwright';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const app = express();
const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || 'job-autopilot-secret-key-2024';

// Rutas de archivos de datos
const usersFilePath = path.join(projectRoot, 'data/users.json');

// Helper para leer/escribir usuarios
function readUsers() {
  try {
    if (!fs.existsSync(usersFilePath)) {
      return [];
    }
    return JSON.parse(fs.readFileSync(usersFilePath, 'utf8'));
  } catch {
    return [];
  }
}

function writeUsers(users) {
  const dataDir = path.dirname(usersFilePath);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  fs.writeFileSync(usersFilePath, JSON.stringify(users, null, 2));
}

// Middleware para verificar JWT
function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return sendJson(res, 401, { error: 'No token provided' });
  }
  
  const token = authHeader.split(' ')[1];
  if (!token) {
    return sendJson(res, 401, { error: 'No token provided' });
  }
  
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    sendJson(res, 401, { error: 'Invalid token' });
  }
}

// Configuración de paths
const configPath = path.join(projectRoot, 'config/config.yaml');
const secretsPath = path.join(projectRoot, 'config/secrets.yaml');
const uploadedCvDir = path.join(projectRoot, 'data/cv');
const defaultUserId = process.env.JOB_AUTOPILOT_USER || 'default';
const portalDefinitions = [
  { id: 'linkedin', name: 'LinkedIn', description: 'Easy Apply', loginSupported: true },
  { id: 'indeed', name: 'Indeed', description: 'Scraping', loginSupported: false },
  { id: 'computrabajo', name: 'Computrabajo', description: 'Scraping', loginSupported: false },
  { id: 'multitrabajo', name: 'Multitrabajo', description: 'Scraping', loginSupported: false }
];

const allowedPlatforms = new Set(['all', 'linkedin', 'indeed', 'computrabajo', 'multitrabajo']);
const allowedModes = new Set(['semi', 'automatic']);
const allowedCommands = new Set(['search', 'apply', 'stats', 'login']);

app.use(cors());
app.use(express.json({ limit: '20mb' }));

let currentRun = null;

// Helpers
function sendJson(res, statusCode, payload) {
  res.status(statusCode).json(payload);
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

function normalizeUserId(userId = defaultUserId) {
  return String(userId || defaultUserId).trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'default';
}

function getPortalProfileDir(portalId, userId = defaultUserId) {
  return path.join(projectRoot, 'data', 'users', normalizeUserId(userId), 'browser-profiles', portalId);
}

function directoryHasFiles(dirPath) {
  try {
    return fs.existsSync(dirPath) && fs.readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

function getPortals(userId = defaultUserId) {
  return portalDefinitions.map(portal => {
    const sessionPath = getPortalProfileDir(portal.id, normalizeUserId(userId));
    const connected = directoryHasFiles(sessionPath);
    return { ...portal, connected, status: connected ? 'connected' : 'disconnected' };
  });
}

// Tracker functions (same as original)
function getStats() {
  const csvPath = path.join(projectRoot, 'data/applications.csv');
  if (!fs.existsSync(csvPath)) return { total: 0, success: 0, failed: 0, pending: 0, byPlatform: {} };
  
  const lines = fs.readFileSync(csvPath, 'utf8').split('\n').filter(Boolean);
  const data = lines.slice(1).map(line => line.split(','));
  
  const stats = { total: data.length, success: 0, failed: 0, pending: 0, byPlatform: {} };
  for (const row of data) {
    const status = (row[5] || '').toLowerCase();
    const platform = row[1] || 'unknown';
    if (status === 'applied' || status === 'success') stats.success++;
    else if (status === 'failed') stats.failed++;
    else stats.pending++;
    stats.byPlatform[platform] = (stats.byPlatform[platform] || 0) + 1;
  }
  return stats;
}

function getRecentApplications() {
  const csvPath = path.join(projectRoot, 'data/applications.csv');
  if (!fs.existsSync(csvPath)) return [];
  
  const lines = fs.readFileSync(csvPath, 'utf8').split('\n').filter(Boolean).slice(-100);
  return lines.slice(1).map(line => {
    const row = line.split(',');
    return {
      date: row[0] || '',
      platform: row[1] || '',
      company: row[2] || '',
      title: row[3] || '',
      url: row[4] || '',
      status: row[5] || '',
      cv: row[6] || '',
      notes: row[7] || '',
      error: row[8] || ''
    };
  }).reverse();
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
    // Siempre automático - sin confirmación manual
    const mode = 'automatic';
    const limit = Math.max(1, Math.min(Number(options.limit) || 10, 50));
    args.push('--platform', platform, '--mode', mode, '--limit', String(limit), '--user', userId);
  }

  if (command === 'login') {
    // Login solo funciona con LinkedIn por ahora
    args.push('--platform', 'linkedin', '--user', userId);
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

  const child = spawn(process.execPath, args, { cwd: projectRoot, env: process.env, shell: false });
  run.child = child;

  const pushLog = (stream, chunk) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      run.logs.push({ at: new Date().toISOString(), stream, line });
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

// Routes
app.get('/api/health', (req, res) => {
  sendJson(res, 200, { ok: true, currentRun: serializeRun(currentRun) });
});

app.get('/api/config', (req, res) => {
  sendJson(res, 200, sanitizeConfig(readConfig()));
});

app.get('/api/portals', (req, res) => {
  const userId = req.query.user || defaultUserId;
  sendJson(res, 200, { userId: normalizeUserId(userId), portals: getPortals(userId) });
});

// Función para verificar sesión usando perfil persistente
async function checkPlatformSession(platform, userId = 'default') {
  const profileDir = path.join(projectRoot, 'data', 'users', userId, 'browser-profiles', platform);
  const hasProfile = fs.existsSync(profileDir) && fs.readdirSync(profileDir).length > 0;
  
  if (!hasProfile) {
    console.log(`[VERIFY] ${platform}: NO tiene perfil`);
    return false;
  }
  
  // Intentar usar el perfil persistente
  try {
    const browser = await chromium.launchPersistentContext(profileDir, {
      headless: false,
    });
    
    const pages = browser.contexts()[0]?.pages() || [];
    if (pages.length > 0) {
      await pages[0].close();
    }
    await browser.close();
    
    console.log(`[VERIFY] ${platform}: SÍ tiene perfil persistente`);
    return true;
  } catch (error) {
    console.log(`[VERIFY] ${platform}: Error usando perfil: ${error.message}`);
    return hasProfile;
  }
}

// Abrir navegador con perfil persistente para login
app.post('/api/portals/login', async (req, res) => {
  const { platform } = req.body;
  const userId = defaultUserId;
  
  const urls = {
    indeed: 'https://www.indeed.com/',
    computrabajo: 'https://www.computrabajo.com.ec/',
    multitrabajo: 'https://www.multitrabajos.com/'
  };
  
  const url = urls[platform];
  if (!url) {
    return sendJson(res, 400, { error: 'Plataforma no soportada' });
  }
  
  const profileDir = path.join(projectRoot, 'data', 'users', userId, 'browser-profiles', platform);
  
  // Crear directorio si no existe
  if (!fs.existsSync(profileDir)) {
    fs.mkdirSync(profileDir, { recursive: true });
  }
  
  let browser;
  try {
    // Usar perfil persistente - Esto guardará las cookies automáticamente
    browser = await chromium.launchPersistentContext(profileDir, {
      headless: false,
    });
    
    const page = await browser.newPage();
    await page.goto(url, { timeout: 15000 });
    
    sendJson(res, 200, { 
      ok: true, 
      message: `Navegador abierto. Iniciá sesión y el perfil se guardará automáticamente.`,
      profileDir: profileDir
    });
    
  } catch (error) {
    console.error(`[LOGIN] Error: ${error.message}`);
    // Si falla con perfil persistente, intentar sin él
    try {
      browser = await chromium.launch({ headless: false });
      const page = await browser.newPage();
      await page.goto(url, { timeout: 15000 });
      
sendJson(res, 200, { 
        ok: true, 
        message: `Navegador abierto (sin perfil). Iniciá sesión.`,
      });
    } catch (e2) {
      if (browser) await browser.close().catch(() => {});
      sendJson(res, 500, { error: e2.message });
    }
  }
});

// Verificar sesión de una plataforma específica usando Playwright
app.post('/api/portals/check', async (req, res) => {
  const { platform, user } = req.body;
  const userId = user || defaultUserId;
  
  try {
    const connected = await checkPlatformSession(platform, userId);
    sendJson(res, 200, { platform, connected });
  } catch (error) {
    sendJson(res, 200, { platform, connected: false, error: error.message });
  }
});

app.get('/api/stats', (req, res) => {
  sendJson(res, 200, { stats: getStats(), recent: getRecentApplications() });
});

app.get('/api/run', (req, res) => {
  sendJson(res, 200, { run: serializeRun(currentRun) });
});

app.post('/api/run', (req, res) => {
  const { command, platform, user, limit, mode } = req.body;
  
  if (currentRun?.status === 'running') {
    return sendJson(res, 409, { error: 'Ya hay una tarea corriendo', run: serializeRun(currentRun) });
  }

  currentRun = createRun(command || 'search', { platform, user, limit, mode });
  sendJson(res, 202, { run: serializeRun(currentRun) });
});

app.post('/api/stop', (req, res) => {
  if (currentRun?.status === 'running' && currentRun.child) {
    currentRun.child.kill('SIGTERM');
    currentRun.status = 'stopping';
    return sendJson(res, 202, { run: serializeRun(currentRun) });
  }
  sendJson(res, 409, { error: 'No hay tarea activa' });
});

app.post('/api/applications/clear', (req, res) => {
  if (currentRun?.status === 'running') {
    return sendJson(res, 409, { error: 'No se puede borrar mientras hay tarea corriendo' });
  }

  const csvPath = path.join(projectRoot, 'data/applications.csv');
  if (!fs.existsSync(csvPath)) {
    return sendJson(res, 200, { ok: true, stats: getStats(), recent: [] });
  }

  const header = 'date,platform,company,job_title,job_url,status,cv_used,notes,error_message\n';
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(projectRoot, `data/applications.backup-${timestamp}.csv`);

  fs.copyFileSync(csvPath, backupPath);
  fs.writeFileSync(csvPath, header, 'utf8');

  sendJson(res, 200, { ok: true, backup: backupPath, stats: getStats(), recent: getRecentApplications() });
});

// ============ AUTH ROUTES ============

// Registro de usuario
app.post('/api/auth/register', async (req, res) => {
  const { email, password, name } = req.body;
  
  if (!email || !password) {
    return sendJson(res, 400, { error: 'Email y contraseña son requeridos' });
  }
  
  // Validar email
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return sendJson(res, 400, { error: 'Email inválido' });
  }
  
  // Validar contraseña (mínimo 6 caracteres)
  if (password.length < 6) {
    return sendJson(res, 400, { error: 'La contraseña debe tener al menos 6 caracteres' });
  }
  
  const users = readUsers();
  
  // Verificar si el email ya existe
  if (users.find(u => u.email.toLowerCase() === email.toLowerCase())) {
    return sendJson(res, 400, { error: 'El email ya está registrado' });
  }
  
  // Hashear contraseña
  const hashedPassword = await bcrypt.hash(password, 10);
  
  // Crear usuario
  const newUser = {
    id: Date.now().toString(),
    email: email.toLowerCase(),
    name: name || email.split('@')[0],
    password: hashedPassword,
    createdAt: new Date().toISOString()
  };
  
  users.push(newUser);
  writeUsers(users);
  
  // Generar token
  const token = jwt.sign(
    { id: newUser.id, email: newUser.email, name: newUser.name },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
  
  sendJson(res, 201, {
    ok: true,
    user: { id: newUser.id, email: newUser.email, name: newUser.name },
    token
  });
});

// Login de usuario
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  
  if (!email || !password) {
    return sendJson(res, 400, { error: 'Email y contraseña son requeridos' });
  }
  
  const users = readUsers();
  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
  
  if (!user) {
    return sendJson(res, 401, { error: 'Credenciales inválidas' });
  }
  
  const validPassword = await bcrypt.compare(password, user.password);
  if (!validPassword) {
    return sendJson(res, 401, { error: 'Credenciales inválidas' });
  }
  
  const token = jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
  
  sendJson(res, 200, {
    ok: true,
    user: { id: user.id, email: user.email, name: user.name },
    token
  });
});

// Verificar token (para mantener sesión)
app.get('/api/auth/me', verifyToken, (req, res) => {
  sendJson(res, 200, {
    user: { id: req.user.id, email: req.user.email, name: req.user.name }
  });
});

// Iniciar servidor
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Job Autopilot API corriendo en http://0.0.0.0:${PORT}`);
  console.log('Endpoints disponibles:');
  console.log('  GET  /api/health   - Estado del servidor');
  console.log('  GET  /api/config  - Configuración');
  console.log('  GET  /api/portals - Portales conectados');
  console.log('  GET  /api/stats   - Estadísticas');
  console.log('  GET  /api/run    - Estado de tarea');
  console.log('  POST /api/run    - Iniciar tarea (search/apply/login)');
  console.log('  POST /api/stop   - Detener tarea');
});