/**
 * Job Autopilot - Main Entry Point
 * Sistema de automatización de postulaciones de trabajo
 */

import { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

import { LinkedInBot } from './platforms/linkedin.js';
import { ComputrabajoBot } from './platforms/computrabajo.js';
import { IndeedBot } from './platforms/indeed.js';
import { MultitrabajoBot } from './platforms/multitrabajo.js';
import { AnswerEngine } from './utils/answer-engine.js';
import { ApplicationPolicy } from './utils/application-policy.js';
import { normalizeApplicationMode } from './utils/application-mode.js';
import { CVManager } from './utils/cv-manager.js';
import {
  getPortalDefinition,
  getPortalProfileDir,
  normalizeUserId,
  writePortalSession
} from './utils/portal-sessions.js';
import { Tracker } from './utils/tracker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

// Cargar configuración
async function loadConfig(runtime = {}) {
  const configPath = path.join(__dirname, '../config/config.yaml');
  const secretsPath = path.join(__dirname, '../config/secrets.yaml');
  
  // Importar yaml dinámicamente
  const yaml = await import('yaml');
  
  const config = yaml.parse(fs.readFileSync(configPath, 'utf8'));
  
  if (fs.existsSync(secretsPath)) {
    const secrets = yaml.parse(fs.readFileSync(secretsPath, 'utf8'));
    config.secrets = secrets;
  }

  config.runtime = {
    ...runtime,
    userId: normalizeUserId(runtime.userId || runtime.user || 'default')
  };
  
  return config;
}

// Logger simple
let logLevel = process.env.LOG_LEVEL || 'info';
const logger = {
  setLevel: level => {
    logLevel = level || 'info';
  },
  info: (...args) => console.log('INFO', ...args),
  success: (...args) => console.log('OK', ...args),
  warning: (...args) => console.warn('WARN', ...args),
  error: (...args) => console.error('ERROR', ...args),
  debug: (...args) => {
    if (logLevel === 'debug') console.log('DEBUG', ...args);
  }
};

// Comando: Search
async function searchCommand(options) {
  logger.info('🔍 Iniciando búsqueda de ofertas...');
  
  const config = await loadConfig({ userId: options.user });
  logger.setLevel(config.bot?.log_level || 'info');
  const cvManager = new CVManager(config.cv);
  const tracker = new Tracker();
  
  // Validar CVs
  const validation = cvManager.validate();
  if (!validation.spanish.exists) {
    logger.warning(`⚠️ CV español no encontrado: ${config.cv.spanish}`);
  }
  if (!validation.english.exists) {
    logger.warning(`⚠️ CV inglés no encontrado: ${config.cv.english}`);
  }
  
  let results = [];
  
  // LinkedIn
  if (options.platform === 'all' || options.platform === 'linkedin') {
    if (config.search?.linkedin?.enabled) {
      logger.info('📌 Buscando en LinkedIn...');
      const bot = new LinkedInBot(config, cvManager, tracker, logger);
      const jobs = await bot.search(config.search.linkedin);
      results.push(...jobs);
      logger.info(`   → ${jobs.length} ofertas encontradas`);
    }
  }
  
  // Indeed
  if (options.platform === 'all' || options.platform === 'indeed') {
    if (config.search?.indeed?.enabled) {
      logger.info('📌 Buscando en Indeed...');
      const bot = new IndeedBot(config, cvManager, tracker, logger);
      const jobs = await bot.search(config.search.indeed);
      results.push(...jobs);
      logger.info(`   → ${jobs.length} ofertas encontradas`);
    }
  }
  
// Computrabajo
  if (options.platform === 'all' || options.platform === 'computrabajo') {
    if (config.search?.computrabajo?.enabled) {
      logger.info('📌 Buscando en Computrabajo...');
      const bot = new ComputrabajoBot(config, cvManager, tracker, logger);
      const jobs = await bot.search(config.search.computrabajo);
      results.push(...jobs);
      logger.info(`   → ${jobs.length} ofertas encontradas`);
    }
  }

  // Multitrabajo
  if (options.platform === 'all' || options.platform === 'multitrabajo') {
    if (config.search?.multitrabajo?.enabled) {
      logger.info('Buscando en Multitrabajo...');
      const bot = new MultitrabajoBot(config, cvManager, tracker, logger);
      const jobs = await bot.search(config.search.multitrabajo);
      results.push(...jobs);
      logger.info(`   -> ${jobs.length} ofertas encontradas`);
    }
  }

  logger.success(`✅ Total: ${results.length} ofertas encontradas`);
  
  // Guardar resultados
  if (options.save) {
    const resultsPath = path.join(__dirname, '../data/jobs.json');
    fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2));
    logger.info(`📁 Resultados guardados en: ${resultsPath}`);
  }
  
  return results;
}

// Comando: Apply
async function applyCommand(options) {
  const config = await loadConfig({ userId: options.user });
  logger.setLevel(config.bot?.log_level || 'info');
  const cvManager = new CVManager(config.cv);
  const tracker = new Tracker();
  const answerEngine = new AnswerEngine(config);
  const applicationPolicy = new ApplicationPolicy(config, logger);
  const mode = normalizeApplicationMode(
    options.interactive ? 'semi' : options.mode,
    config.application?.mode || 'semi'
  );
  
  const maxPerDay = config.bot?.max_applications_per_day || 15;
  const limit = options.limit || maxPerDay;
  
  let appliedCount = 0;
  let currentBot = null;
  logger.info(`Iniciando postulaciones | modo=${mode} | limite=${limit}`);
  const platformOrder = ['indeed', 'linkedin', 'computrabajo', 'multitrabajo'];
  
  for (const platformName of platformOrder) {
    if (options.platform !== 'all' && options.platform !== platformName) continue;
    
    const BotClass = platformName === 'linkedin' ? LinkedInBot 
                  : platformName === 'indeed' ? IndeedBot
                  : platformName === 'multitrabajo' ? MultitrabajoBot
                  : ComputrabajoBot;
    
    if (!config.search?.[platformName]?.enabled) continue;
    
    if (appliedCount >= limit) {
      logger.warning(`⚠️ Alcanzaste el límite de ${limit} aplicaciones por día`);
      break;
    }
    
    logger.debug(`Preparando plataforma: ${platformName}`);
    
    try {
      // Si ya hay un bot activo con navegador abierto, reuse it
      if (currentBot && currentBot.platform === platformName && currentBot.browser) {
        // Mismo bot, continuar
      } else {
        // Cerrar navegador anterior si existe
        if (currentBot) {
          try { await currentBot.close(false); } catch (e) {}
        }
        currentBot = new BotClass(config, cvManager, tracker, logger);
      }
      
      // No cerrar entre plataformas, solo al final
      const count = await currentBot.apply(limit - appliedCount, {
        keepOpen: options.keepOpen,
        mode,
        answerEngine,
        applicationPolicy
      });
      
      appliedCount += count;
      logger.info(`${platformName}: ${count} aplicaciones enviadas`);
    } catch (e) {
      logger.error(`   → Error en ${platformName}: ${e.message}`);
    }
  }
  
  // Cerrar navegador al final (o mantener abierto si keepOpen)
  if (currentBot) {
    await currentBot.close(options.keepOpen);
  }
  
  logger.success(`Total: ${appliedCount} aplicaciones enviadas`);
  return appliedCount;
}

// Comando: Login
async function genericPortalHasSession(page, portal) {
  const currentUrl = page.url().toLowerCase();
  const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
  const normalizedText = bodyText.toLowerCase();
  const isLoginUrl = currentUrl.includes('login') || currentUrl.includes('signin') || currentUrl.includes('sign-in');
  const hasLoggedOutText = (portal.loggedOutPatterns || []).some(pattern => normalizedText.includes(pattern));

  return !isLoginUrl && !hasLoggedOutText;
}

async function genericPortalLogin(config, portal, logger) {
  const userId = config.runtime.userId;
  const userDataDir = getPortalProfileDir(projectRoot, portal.id, userId);
  fs.mkdirSync(userDataDir, { recursive: true });

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1280, height: 900 },
    args: ['--no-sandbox']
  });
  const page = await context.newPage();

  try {
    logger.info(`${portal.name}: comprobando sesión guardada...`);
    await page.goto(portal.sessionCheckUrl || portal.loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);

    if (await genericPortalHasSession(page, portal)) {
      logger.success(`${portal.name}: sesión ya iniciada`);
      return { connected: true, url: page.url() };
    }

    logger.info(`${portal.name}: abrimos navegador para iniciar sesión manualmente.`);
    logger.info('   Cuando el portal confirme el login, cierro y guardo el estado.');
    await page.goto(portal.loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(5000);
      if (await genericPortalHasSession(page, portal)) {
        logger.success(`${portal.name}: sesión iniciada`);
        return { connected: true, url: page.url() };
      }
    }

    logger.warning(`${portal.name}: no se pudo confirmar sesión iniciada dentro de 5 minutos.`);
    return { connected: false, url: page.url(), error: 'No se pudo confirmar sesión iniciada' };
  } finally {
    await context.close();
  }
}

async function loginCommand(options) {
  const platform = String(options.platform || 'linkedin').toLowerCase();
  const portal = getPortalDefinition(platform);
  const config = await loadConfig({
    userId: options.user,
    loginHeadless: false
  });
  logger.setLevel(config.bot?.log_level || 'info');
  const cvManager = new CVManager(config.cv);
  const tracker = new Tracker();

  if (!portal) {
    logger.warning(`Portal no soportado: ${platform}`);
    return false;
  }

  logger.info(`Iniciando login persistente | plataforma=${platform} | usuario=${config.runtime.userId}`);

  if (platform === 'linkedin') {
    const bot = new LinkedInBot(config, cvManager, tracker, logger);

    try {
      const loggedIn = await bot.login();
      writePortalSession(projectRoot, config.runtime.userId, platform, {
        connected: loggedIn,
        verifiedAt: loggedIn ? new Date().toISOString() : null,
        lastCheckedAt: new Date().toISOString(),
        lastUrl: bot.page?.url?.() || '',
        lastError: loggedIn ? '' : 'No se pudo confirmar sesión iniciada'
      });

      if (loggedIn) {
        logger.success(`LinkedIn conectado para usuario ${config.runtime.userId}`);
      } else {
        logger.warning('LinkedIn no quedó conectado. Revisá la ventana del navegador o intentá de nuevo.');
      }
      return loggedIn;
    } finally {
      await bot.close(options.keepOpen);
    }
  }

  const result = await genericPortalLogin(config, portal, logger);
  writePortalSession(projectRoot, config.runtime.userId, platform, {
    connected: result.connected,
    verifiedAt: result.connected ? new Date().toISOString() : null,
    lastCheckedAt: new Date().toISOString(),
    lastUrl: result.url || '',
    lastError: result.error || ''
  });
  return result.connected;
}

// Comando: Stats
async function statsCommand() {
  const tracker = new Tracker();
  const stats = tracker.getStats();
  
  console.log('\n📊 ESTADÍSTICAS DE POSTULACIONES');
  console.log('='.repeat(40));
  console.log(`Total aplicadas: ${stats.total}`);
  console.log(`Exitosas: ${stats.success}`);
  console.log(`Fallidas: ${stats.failed}`);
  console.log(`En espera: ${stats.pending}`);
  console.log('\nPor plataforma:');
  for (const [platform, count] of Object.entries(stats.byPlatform)) {
    console.log(`  ${platform}: ${count}`);
  }
  console.log('='.repeat(40));
}

// Main
const program = new Command();

program
  .name('job-autopilot')
  .description('Job Autopilot - Automatiza tus postulaciones de trabajo')
  .version('1.0.0');

program
  .command('search')
  .description('Buscar ofertas de trabajo')
  .option('-p, --platform <platform>', 'Plataforma (all, linkedin, indeed, computrabajo, multitrabajo)', 'all')
  .option('-u, --user <user>', 'Usuario local', 'default')
  .option('-s, --save', 'Guardar resultados')
  .action(searchCommand);

program
  .command('apply')
  .description('Aplicar a ofertas')
  .option('-p, --platform <platform>', 'Plataforma', 'all')
  .option('-l, --limit <limit>', 'Límite de aplicaciones', parseInt)
  .option('-m, --mode <mode>', 'Modo (automatic, semi)', undefined)
  .option('-i, --interactive', 'Alias de modo semi-automatico')
  .option('-k, --keep-open', 'Mantener navegador abierto al final')
  .option('-u, --user <user>', 'Usuario local', 'default')
  .action(applyCommand);

program
  .command('login')
  .description('Iniciar sesión persistente en un portal')
  .option('-p, --platform <platform>', 'Plataforma', 'linkedin')
  .option('-u, --user <user>', 'Usuario local', 'default')
  .option('-k, --keep-open', 'Mantener navegador abierto al final')
  .action(loginCommand);

program
  .command('stats')
  .description('Ver estadísticas')
  .action(statsCommand);

program.parse();
