/**
 * Indeed Bot - Automatización de Indeed con Playwright
 */

import path from 'path';
import { mkdir } from 'fs/promises';
import { chromium } from 'playwright';
import { AnswerEngine } from '../utils/answer-engine.js';
import { ApplicationPolicy } from '../utils/application-policy.js';

export class IndeedBot {
  constructor(config, cvManager, tracker, logger) {
    this.config = config;
    this.cvManager = cvManager;
    this.tracker = tracker;
    this.platform = 'indeed';
    this.logger = logger;
    this.browser = null;
    this.page = null;
  }

  async initBrowser() {
    const headless = this.config.bot?.headless || false;
    const userId = this.config.runtime?.userId || 'default';
    const userDataDir = path.resolve(process.cwd(), 'data', 'users', userId, 'browser-profiles', 'indeed');
    await mkdir(userDataDir, { recursive: true });

    this.context = await chromium.launchPersistentContext(userDataDir, {
      headless,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--disable-dev-shm-usage',
        '--no-sandbox',
        '--disable-infobars'
      ],
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      viewport: { width: 390, height: 844 },
      locale: 'en-US',
      permissions: ['geolocation'],
      timezoneId: 'America/New_York',
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true
    });
    this.browser = this.context.browser() || this.context;
    this.page = await this.context.newPage();

    // Ocultar webdriver
    await this.page.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
  }
  async close(keepOpen = false) {
    const shouldKeepOpen = !this.config.bot?.headless && (keepOpen || this._keepOpen);
    if (!shouldKeepOpen && this.browser) {
      await this.browser.close();
    } else if (shouldKeepOpen) {
      console.log('\\nNavegador visible abierto. Presiona Ctrl+C en esta terminal para cerrar.\\n');
    }
  }

  async getJobCards() {
    let jobCards = await this.page.$$('.jobsearch-ResultsList > li');
    if (jobCards.length === 0) jobCards = await this.page.$$('.job-card');
    if (jobCards.length === 0) jobCards = await this.page.$$('[data-jk]');
    if (jobCards.length === 0) jobCards = await this.page.$$('.jobsearch-ResultItem');
    return jobCards;
  }

  async dismissOverlays() {
    try {
      const closeSelectors = [
        '[aria-label="Close"]',
        'button[aria-label="Close"]',
        'button:has-text("Close")',
        'button:has-text("No thanks")',
        '[data-testid="app-download-promo-bottom-sheet"] button'
      ];

      for (const selector of closeSelectors) {
        const button = await this.page.$(selector);
        if (!button) continue;
        try {
          await button.click({ force: true, timeout: 1500 });
          await this.page.waitForTimeout(300);
          break;
        } catch (e) {
          // Try removing overlays below.
        }
      }

      await this.page.evaluate(() => {
        const overlaySelectors = [
          '[data-testid="app-download-promo-bottom-sheet"]',
          '#mosaic-aboveSerpNav [data-testid="app-download-promo-bottom-sheet"]',
          '[class*="app-download-promos"]',
          '[id*="mosaic"] [data-testid*="app-download"]'
        ];

        for (const selector of overlaySelectors) {
          document.querySelectorAll(selector).forEach(element => element.remove());
        }
      });
    } catch (e) {
      this.logger.debug?.(`No se pudo cerrar overlay de Indeed: ${e.message}`);
    }
  }

  /**
   * Busca ofertas de trabajo
   */
  async search(searchConfig, keepOpen = false) {
    const jobs = [];
    
    if (!this.browser) {
      await this.initBrowser();
    }
    
    this._keepOpen = keepOpen;

    const keywords = searchConfig.keywords || [];
    const location = searchConfig.location || '';
    const country = searchConfig.country || 'ec';
    
    // URL base por país
    const baseURLs = {
      ec: 'https://www.indeed.com',
      ar: 'https://ar.indeed.com',
      mx: 'https://mx.indeed.com',
      co: 'https://co.indeed.com',
      us: 'https://www.indeed.com'
    };
    
    const baseURL = baseURLs[country] || baseURLs.ec;
    
    for (const keyword of keywords) {
      try {
        let url = `${baseURL}/jobs?q=${encodeURIComponent(keyword)}`;
        
        if (location) {
          url += `&l=${encodeURIComponent(location)}`;
        }
        
        if (searchConfig.radius) {
          url += `&radius=${searchConfig.radius}`;
        }
        
        this.logger.info(`🔍 Buscando: ${keyword} en ${location}`);
        
        await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await this.page.waitForTimeout(3000);
        await this.dismissOverlays();
        
        // Guardar screenshot para debug
        await this.page.screenshot({ path: 'data/debug-indeed.png' });
        
        // Scroll para cargar más resultados
        await this.page.evaluate(() => {
          window.scrollTo(0, 500);
        });
        await this.page.waitForTimeout(1000);
        
        // Debug - obtener todo el HTML
        const htmlContent = await this.page.content();
        const hasJobs = htmlContent.includes('job') || htmlContent.includes('Job');
        this.logger.info(`🔍 DEBUG: HTML contains 'job': ${hasJobs}`);
        
        // Indeed selectors - intentar más selectores
        let jobCards = await this.page.$$('.jobsearch-ResultsList > li');
        if (jobCards.length === 0) {
          jobCards = await this.page.$$('.job-card-container');
        }
        if (jobCards.length === 0) {
          jobCards = await this.page.$$('li.job-card');
        }
        if (jobCards.length === 0) {
          jobCards = await this.page.$$('[data-jk]');
        }
        
        this.logger.info(`🔍 DEBUG Indeed: ${jobCards.length} cards encontrados`);
        
        for (const card of jobCards) {
          try {
            // Extraer información del card - obtener HTML completo
            const cardHtml = await card.innerHTML();
            const cardText = await card.textContent();
            
            // Buscar link - Indeed usualmente tiene el link del trabajo
            let href = '';
            
            // Buscar en el HTML directamente
            const titleLinkMatch = cardHtml.match(/<a[^>]+href="([^"]+)"[^>]*>/);
            if (titleLinkMatch) {
              href = titleLinkMatch[1];
            }
            
            // El título es usualmente lo primero en el texto
            const lines = cardText.split('\n').filter(l => l.trim().length > 0);
            const title = lines[0]?.trim() || 'Unknown';
            
            // Buscar compañía y ubicación del HTML - selectores de Indeed
            const companyMatch = cardHtml.match(/<span[^>]*class="[^"]*companyName[^"]*"[^>]*>([^<]+)/);
            const locationMatch = cardHtml.match(/<div[^>]*class="[^"]*companyLocation[^"]*"[^>]*>([^<]+)/);
            
            const company = companyMatch ? companyMatch[1].trim() : (lines[1]?.trim() || 'N/A');
            const location = locationMatch ? locationMatch[1].trim() : 'Remote';
            
            // Limpiar URL
            let fullUrl = '';
            if (href && !href.startsWith('http') && !href.startsWith('//')) {
              fullUrl = baseURL + href;
            } else if (href.startsWith('//')) {
              fullUrl = 'https:' + href;
            } else if (href.startsWith('http')) {
              fullUrl = href;
            }
            
            if (title && title.length > 3 && !title.toLowerCase().includes('new job')) {
              jobs.push({
                platform: 'indeed',
                title,
                company,
                location,
                url: fullUrl,
                country
              });
            }
          } catch (e) {
            // Skip individual errors
          }
        }
        
        this.logger.info(`🔍 Indeed: Extraídos ${jobs.length} trabajos válidos`);
        
        // Debug: mostrar primeros 3
        if (jobs.length > 0) {
          this.logger.info(`🔍 Primer trabajo: ${jobs[0].title} - URL: ${jobs[0].url?.substring(0, 50)}...`);
        }
        
      } catch (e) {
        this.logger.error(`Error buscando ${keyword}: ${e.message}`);
      }
    }

    await this.close(this._keepOpen || keepOpen);
    
    this.logger.info(`🔍 Indeed (${country.toUpperCase()}): ${jobs.length} ofertas encontradas`);
    return jobs;
  }
  
  /**
   * Aplica automáticamente a ofertas - busca y aplica directamente
   */
  async apply(maxCount = 10, options = false) {
    const keepOpen = typeof options === 'boolean' ? options : options.keepOpen || false;
    const mode = typeof options === 'object' ? options.mode : this.config.application?.mode;
    const answerEngine = typeof options === 'object' && options.answerEngine
      ? options.answerEngine
      : new AnswerEngine(this.config);
    const applicationPolicy = typeof options === 'object' && options.applicationPolicy
      ? options.applicationPolicy
      : new ApplicationPolicy(this.config, this.logger);

    if (!this.browser) {
      await this.initBrowser();
    }
    
    this._keepOpen = keepOpen;
    
    let applied = 0;
    const delay = (this.config.bot?.delay_between_applications || 30) * 1000;
    const keywords = ['Full Stack Developer', 'Backend Developer', 'Python Developer', 'Frontend Developer', 'QA Automation'];
    const location = 'Remote';
    
    this.logger.info(`📝 Buscando y aplicando en Indeed...`);

    for (const keyword of keywords) {
      if (applied >= maxCount) break;
      
      try {
        // Versión desktop de Indeed
        let url = `https://www.indeed.com/jobs?q=${encodeURIComponent(keyword)}&l=${encodeURIComponent(location)}&sort=date`;
        this.logger.info(`🔍 Buscando: ${keyword}`);
        
        await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await this.page.waitForTimeout(3000);
        
        // Cerrar popup de descarga de app si aparece
        try {
          const closeBtn = await this.page.$('[aria-label="Close"], [data-testid="app-download-promo-bottom-sheet"] button, .close-button');
          if (closeBtn) {
            await closeBtn.click();
            await this.page.waitForTimeout(500);
          }
        } catch (e) {}
        
        // Scroll arriba
        await this.page.evaluate(() => window.scrollTo(0, 0));
        await this.page.waitForTimeout(500);
        
        // Guardar screenshot
        const html = await this.page.content();
        const hasList = html.includes('jobsearch-ResultsList') || html.includes('job-card');
        this.logger.info(`🔍 HTML tiene resultados: ${hasList}`);
        
        // Scroll
        await this.page.evaluate(() => window.scrollTo(0, 500));
        await this.page.waitForTimeout(1000);
        
        // Obtener ofertas - más selectores
        let jobCards = await this.getJobCards();
        
        this.logger.info(`🔍 Encontrados ${jobCards.length} cards`);
        
        const cardCount = jobCards.length;
        for (let cardIndex = 0; cardIndex < cardCount; cardIndex++) {
          if (applied >= maxCount) break;
          
          try {
            jobCards = await this.getJobCards();
            const card = jobCards[cardIndex];
            if (!card) continue;

            const cardText = await card.textContent();
            const lines = cardText.split('\n').filter(l => l.trim().length > 0);
            const title = lines[0]?.trim() || 'Unknown';
            const company = lines[1]?.trim() || 'N/A';
            
            if (!title || title.length < 3) continue;
            
            this.logger.info(`📝 Aplicando: ${title} @ ${company}`);
            
            // Click forzado para evitar overlays
            await this.dismissOverlays();
            await card.click({ force: true, timeout: 10000 });
            await this.page.waitForTimeout(3000);
            await this.dismissOverlays();
            
            // Buscar botón de aplicar - versión móvil
            let applyButton = await this.page.$('button:has-text("Apply"), a:has-text("Apply"), .icl-Button, [data-testid="apply-button"]');
            
            if (applyButton) {
              await this.dismissOverlays();
              await applyButton.click({ force: true, timeout: 10000 });
              await this.page.waitForTimeout(2000);
              await this.dismissOverlays();
              
              // Completar formulario sin asumir envio.
              await this.fillForm({ answerEngine });
              const submitDecision = await applicationPolicy.evaluateBeforeSubmit({
                page: this.page,
                platform: 'indeed',
                mode,
                jobInfo: { title, company, url: this.page.url() }
              });
              let status = 'pending_review';
              let notes = submitDecision.reason;

              if (submitDecision.allow) {
                const submitted = await this.submitApplication();
                status = submitted ? 'applied' : 'pending_review';
                notes = submitted ? 'automatic submit clicked' : 'automatic mode allowed but submit button was not found';
              }
              
              // Registrar
              const cvInfo = this.cvManager.getCV();
              const jobUrl = this.page.url();
              this.tracker.addApplication('indeed', company, title, jobUrl, status, cvInfo.path, notes);
              
              if (status === 'applied') {
                applied++;
                this.logger.success('   Aplicado!');
              } else {
                this.logger.warning(`   Quedo listo para revision manual: ${submitDecision.reason}`);
                this._keepOpen = !this.config.bot?.headless;
                if (this.config.bot?.headless) {
                  this.logger.warning('   Headless activo: no se abre navegador externo para revisar.');
                }
                return applied;
              }
            } else {
              // Ir atrás
              await this.page.goBack();
              await this.page.waitForTimeout(1000);
            }
            
            await this.page.waitForTimeout(delay);
            
          } catch (e) {
            this.logger.error(`   ❌ Error: ${e.message}`);
            // Intentar volver
            try { await this.page.goBack(); } catch {}
            await this.page.waitForTimeout(1000);
          }
        }
        
      } catch (e) {
        this.logger.error(`Error en búsqueda ${keyword}: ${e.message}`);
      }
    }

    await this.close(keepOpen);
    this.logger.success(`✅ Indeed: ${applied} aplicaciones enviadas`);
    return applied;
  }
  
  /**
   * Completa el formulario de aplicación
   */
  async submitApplication() {
    await this.dismissOverlays();

    const submitSelectors = [
      'button:has-text("Submit")',
      'button:has-text("Submit application")',
      'button:has-text("Apply")',
      'button:has-text("Enviar")',
      'button:has-text("Postular")',
      'button[type="submit"]',
      '[data-testid="ia-continue-button"]',
      '[data-testid="apply-button"]'
    ];

    for (const selector of submitSelectors) {
      const buttons = await this.page.$$(selector);
      for (const button of buttons) {
        try {
          const text = (await button.textContent()) || '';
          const normalized = text.toLowerCase();
          if (normalized.includes('save') || normalized.includes('guardar') || normalized.includes('back') || normalized.includes('volver')) {
            continue;
          }

          const visible = await button.isVisible();
          const disabled = await button.isDisabled();
          if (!visible || disabled) continue;

          await this.dismissOverlays();
          await button.click({ force: true, timeout: 10000 });
          await this.page.waitForTimeout(2500);
          this.logger.info(`   Submit clickeado: "${text.trim() || selector}"`);
          return true;
        } catch (e) {
          // Try next button.
        }
      }
    }

    this.logger.warning('   No encontre boton final de submit para Indeed');
    return false;
  }

  async fillForm(options = {}) {
    const answerEngine = options.answerEngine || new AnswerEngine(this.config);
    const profile = answerEngine.getProfileSnapshot();
    try {
      // Subir CV
      const fileInputs = await this.page.$$('input[type="file"]');
      for (const input of fileInputs) {
        const cvInfo = this.cvManager.getCV();
        if (cvInfo.exists) {
          await input.setInputFiles(cvInfo.path);
          await this.page.waitForTimeout(1000);
        }
      }
      
      // Teléfono
      const phoneInputs = await this.page.$$('input[type="tel"], input[name*="phone"], input[id*="phone"]');
      for (const input of phoneInputs) {
        await input.fill(profile.phone);
      }
      
    } catch (e) {
      this.logger.warning(`   ⚠️ Error en formulario: ${e.message}`);
    }
  }
}
