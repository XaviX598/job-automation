/**
 * LinkedIn Bot - AutomatizaciÃ³n de postulaciones en LinkedIn
 */

import path from 'path';
import { mkdir } from 'fs/promises';
import { chromium } from 'playwright';
import { AnswerEngine } from '../utils/answer-engine.js';
import { APPLICATION_MODES } from '../utils/application-mode.js';
import { ApplicationPolicy } from '../utils/application-policy.js';

const LINKEDIN_USERNAME_SELECTOR = [
  '#username',
  'input[name="session_key"]',
  'input[autocomplete="username"]',
  'input[type="email"]'
].join(', ');

const LINKEDIN_PASSWORD_SELECTOR = [
  '#password',
  'input[name="session_password"]',
  'input[autocomplete="current-password"]',
  'input[type="password"]'
].join(', ');

const LINKEDIN_SUBMIT_SELECTOR = [
  'button[type="submit"]',
  'button[data-id="sign-in-form__submit-btn"]',
  'button.sign-in-form__submit-btn',
  'input[type="submit"]'
].join(', ');

export class LinkedInBot {
  constructor(config, cvManager, tracker, logger) {
    this.config = config;
    this.cvManager = cvManager;
    this.tracker = tracker;
    this.logger = logger;
    this.platform = 'linkedin';
    this.browser = null;
    this.context = null;
    this.page = null;
  }
  
  /**
   * Inicializa el navegador con un perfil persistente.
   * Esto permite iniciar sesiÃ³n en LinkedIn una vez y reutilizar cookies/sesiÃ³n
   * en las siguientes ejecuciones.
   */
  async initBrowser(options = {}) {
    const userId = options.userId || this.config.runtime?.userId || 'default';
    const userDataDir = options.userDataDir || path.resolve(
      process.cwd(),
      'data',
      'users',
      userId,
      'browser-profiles',
      'linkedin'
    );
    await mkdir(userDataDir, { recursive: true });
    const headless = options.headless ?? this.config.bot?.headless ?? false;

    const useMobileViewport = this.config.search?.linkedin?.viewport === 'mobile';
    const contextOptions = useMobileViewport
      ? {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
        }
      : {
          viewport: { width: 1280, height: 900 }
        };

    this.context = await chromium.launchPersistentContext(userDataDir, {
      headless,
      args: ['--no-sandbox'],
      ...contextOptions
    });
    this._activeHeadless = headless;
    this.browser = this.context.browser() || this.context;
    this.page = await this.context.newPage();
  }
  
  /**
   * Cierra el navegador
   */
  async close(keepOpen = false) {
    const shouldKeepOpen = !this._activeHeadless && (keepOpen || this._keepOpen);
    if (!shouldKeepOpen && this.browser) {
      await this.browser.close();
      this.page = null;
      this.context = null;
      this.browser = null;
      this._activeHeadless = null;
    } else if (shouldKeepOpen) {
      console.log('\\nNavegador visible abierto. Presiona Ctrl+C en esta terminal para cerrar.\\n');
    }
  }

  async captureDebugScreenshot(label) {
    if (!this.config.bot?.screenshot_on_error || !this.page) return;

    try {
      const folder = path.resolve(process.cwd(), this.config.bot?.screenshot_folder || 'data/screenshots');
      await mkdir(folder, { recursive: true });
      const screenshotPath = path.join(folder, `${label}-${Date.now()}.png`);
      await this.page.screenshot({ path: screenshotPath, fullPage: true });
      this.logger.info(`   Screenshot de diagnostico: ${screenshotPath}`);
    } catch (e) {
      this.logger.warning(`   No se pudo guardar screenshot de diagnostico: ${e.message}`);
    }
  }

  async getLinkedInSessionState() {
    const currentUrl = this.page.url();
    const bodyText = await this.page.evaluate(() => document.body.innerText).catch(() => '');
    const normalizedText = bodyText.toLowerCase();
    const cookies = this.context
      ? await this.context.cookies('https://www.linkedin.com').catch(() => [])
      : [];
    const hasAuthCookie = cookies.some(cookie => cookie.name === 'li_at');
    const hasSessionElement = await this.page
      .$([
        '.global-nav__me',
        'img.global-nav__me-photo',
        '.feed-identity-module',
        '.feed-shared-update-v2',
        '.scaffold-finite-scroll'
      ].join(', '))
      .catch(() => null);
    const hasLoginButton = await this.page
      .$([
        '.nav__button-secondary',
        'button[data-test-id="login-submit"]',
        LINKEDIN_SUBMIT_SELECTOR
      ].join(', '))
      .catch(() => null);
    const isLoginPage =
      currentUrl.includes('/login') ||
      currentUrl.includes('/uas/login') ||
      normalizedText.includes('iniciar sesiÃ³n') ||
      normalizedText.includes('iniciar sesion') ||
      normalizedText.includes('sign in');
    const needsVerification =
      currentUrl.includes('checkpoint') ||
      currentUrl.includes('captcha') ||
      normalizedText.includes('captcha') ||
      normalizedText.includes('security check') ||
      normalizedText.includes('verify you are human') ||
      normalizedText.includes('comprueba que eres humano') ||
      normalizedText.includes('verificaciÃ³n') ||
      normalizedText.includes('verificacion');

    return {
      currentUrl,
      hasSession: (hasAuthCookie || !!hasSessionElement) && !isLoginPage && !needsVerification,
      hasAuthCookie,
      hasSessionElement: !!hasSessionElement,
      hasLoginButton: !!hasLoginButton,
      isLoginPage,
      needsVerification
    };
  }

  async fillLoginForm(secrets) {
    const usernameInput = await this.page.waitForSelector(LINKEDIN_USERNAME_SELECTOR, {
      state: 'visible',
      timeout: 30000
    });
    await usernameInput.fill(secrets.username);
    await this.page.waitForTimeout(1000);

    const passwordInput = await this.page.waitForSelector(LINKEDIN_PASSWORD_SELECTOR, {
      state: 'visible',
      timeout: 30000
    });
    await passwordInput.fill(secrets.password);
    await this.page.waitForTimeout(1000);

    const submitButton = await this.page.waitForSelector(LINKEDIN_SUBMIT_SELECTOR, {
      state: 'visible',
      timeout: 30000
    });
    await submitButton.click();
    await this.page.waitForTimeout(10000);
  }

  async waitForManualLogin(timeoutMs = 300000) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const state = await this.getLinkedInSessionState();
      if (state.hasSession) {
        this.logger.success('Sesion de LinkedIn iniciada manualmente');
        return true;
      }

      await this.page.waitForTimeout(5000);
    }

    this.logger.warning('No se pudo confirmar la sesion despues de esperar login manual.');
    await this.captureDebugScreenshot('linkedin-manual-login-timeout');
    return false;
  }

  async reopenVisibleLogin() {
    if (!this._activeHeadless) return;

    this.logger.warning('No aparecio el formulario de LinkedIn en headless; reabriendo navegador visible para iniciar sesion una vez.');
    await this.close(false);
    await this.initBrowser({ headless: false });
    await this.page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await this.page.waitForTimeout(5000);
    this.logger.info('   Completa el login/verificacion en la ventana visible si LinkedIn lo pide.');
  }

  async completeLoginForm(secrets) {
    this.logger.debug(`   URL de login: ${this.page.url()}`);

    try {
      await this.fillLoginForm(secrets);
      return true;
    } catch (e) {
      await this.captureDebugScreenshot('linkedin-login-form-not-found');

      if (!this._activeHeadless) {
        this.logger.warning(`No se pudo automatizar el formulario de LinkedIn: ${e.message}`);
        this.logger.warning('Completalo manualmente en la ventana visible. El bot espera hasta 5 minutos.');
        return await this.waitForManualLogin();
      }

      await this.reopenVisibleLogin();
      try {
        await this.fillLoginForm(secrets);
        return true;
      } catch (visibleError) {
        this.logger.warning(`No se pudo automatizar el formulario de LinkedIn: ${visibleError.message}`);
        this.logger.warning('Completalo manualmente en la ventana visible. El bot espera hasta 5 minutos.');
        return await this.waitForManualLogin();
      }
    }
  }

  async waitForManualVerificationIfNeeded() {
    const state = await this.getLinkedInSessionState();

    if (!state.needsVerification) {
      return true;
    }

    this.logger.warning('LinkedIn requiere verificacion adicional');
    if (this.config.bot?.headless) {
      await this.captureDebugScreenshot('linkedin-verification-required');
      await this.reopenVisibleLogin();
      return await this.waitForManualLogin();
    }

    this.logger.warning('Completa la verificacion manualmente en el navegador');
    this.logger.info('   Esperando 180 segundos para que completes el login...');
    return await this.waitForManualLogin(180000);
  }

  async getActiveEasyApplyRoot() {
    const directModal = await this.page
      .$('[data-test-modal-id="easy-apply-modal"], .jobs-easy-apply-modal')
      .catch(() => null);
    if (directModal && await directModal.isVisible().catch(() => false)) {
      return directModal;
    }

    const modalCandidates = await this.page
      .$$('.artdeco-modal-overlay--is-top-layer, .artdeco-modal')
      .catch(() => []);

    for (const modal of modalCandidates) {
      const isVisible = await modal.isVisible().catch(() => false);
      if (!isVisible) continue;

      const modalSignature = await modal.evaluate(el => {
        const parts = [
          el.getAttribute('data-test-modal-id'),
          el.className,
          el.innerText
        ];
        return parts
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .toLowerCase();
      }).catch(() => '');

      if (
        modalSignature.includes('easy-apply') ||
        modalSignature.includes('easy apply') ||
        modalSignature.includes('solicitud sencilla') ||
        modalSignature.includes('enviar solicitud') ||
        modalSignature.includes('submit application')
      ) {
        return modal;
      }
    }

    return null;
  }

  async getButtonLabel(button) {
    return await button.evaluate(btn => {
      const parts = [
        btn.innerText,
        btn.textContent,
        btn.getAttribute('aria-label'),
        btn.getAttribute('title'),
        btn.getAttribute('data-control-name')
      ];

      return parts
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    }).catch(() => '');
  }

  isPlaceholderDropdownLabel(label) {
    const normalizedLabel = this.normalizeConfirmationText(label);
    return normalizedLabel.includes('selecciona una opcion') ||
      normalizedLabel.includes('select an option');
  }

  isAffirmativeOptionLabel(label) {
    const normalizedLabel = this.normalizeConfirmationText(label);
    return normalizedLabel === 'si' ||
      normalizedLabel === 'sí' ||
      normalizedLabel === 'yes' ||
      normalizedLabel.startsWith('si,') ||
      normalizedLabel.startsWith('sí,') ||
      normalizedLabel.startsWith('yes,') ||
      normalizedLabel.includes('si ') ||
      normalizedLabel.includes('yes ');
  }

  isNegativeOptionLabel(label) {
    const normalizedLabel = this.normalizeConfirmationText(label);
    return normalizedLabel === 'no' ||
      normalizedLabel.startsWith('no,') ||
      normalizedLabel.includes('no ');
  }

  isLikelyLinkedInYesNoDropdownContext(context) {
    const normalizedContext = this.normalizeConfirmationText(context);
      return normalizedContext.includes('disponibilidad') ||
        normalizedContext.includes('available') ||
        normalizedContext.includes('speaking with clients') ||
        normalizedContext.includes('clients over the phone') ||
        normalizedContext.includes('phone in english') ||
        normalizedContext.includes('clientes por telefono') ||
        normalizedContext.includes('8 horas') ||
      normalizedContext.includes('40 horas') ||
      normalizedContext.includes('entiendo') ||
      normalizedContext.includes('acepto') ||
      normalizedContext.includes('abierto') ||
      normalizedContext.includes('contrato') ||
      normalizedContext.includes('prestacion') ||
      normalizedContext.includes('servicios') ||
      normalizedContext.includes('services') ||
      normalizedContext.includes('invoice') ||
      normalizedContext.includes('zona horaria') ||
      normalizedContext.includes('festivos') ||
      normalizedContext.includes('panama') ||
      normalizedContext.includes('adaptarse') ||
      normalizedContext.includes('aceptar') ||
      normalizedContext.includes('proyecto') ||
      normalizedContext.includes('proyectos') ||
      normalizedContext.includes('meses') ||
      normalizedContext.includes('cuentas con') ||
      normalizedContext.includes('cuenta con') ||
      normalizedContext.includes('has liderado') ||
      normalizedContext.includes('lider de proyectos') ||
      normalizedContext.includes('personal a cargo') ||
      normalizedContext.includes('data engineering') ||
      normalizedContext.includes('activos') ||
      normalizedContext.includes('pasivos') ||
      normalizedContext.includes('herramientas de ia') ||
      normalizedContext.includes('ia como') ||
      normalizedContext.includes('claude code') ||
      normalizedContext.includes('cursor') ||
      normalizedContext.includes('trabajo diario') ||
      normalizedContext.includes('daily work') ||
      normalizedContext.includes('ai tools') ||
      normalizedContext.includes('resume in english') ||
      normalizedContext.includes('cv in english') ||
      normalizedContext.includes('english resume') ||
      normalizedContext.includes('english cv') ||
      normalizedContext.includes('autorizacion') ||
      normalizedContext.includes('eligible') ||
      normalizedContext.includes('visa') ||
      normalizedContext.includes('sponsorship') ||
      normalizedContext.includes('patrocinio') ||
      normalizedContext.includes('reubicacion') ||
      normalizedContext.includes('relocation');
  }

  isNegativeLinkedInYesNoDropdownContext(context) {
    const normalizedContext = this.normalizeConfirmationText(context);
    const asksIfHasVisa = normalizedContext.includes('visa') && (
      normalizedContext.includes('tienes') ||
      normalizedContext.includes('posees') ||
      normalizedContext.includes('cuentas con') ||
      normalizedContext.includes('have') ||
      normalizedContext.includes('has')
    );
    const asksSponsorshipRequirement = (
      normalizedContext.includes('sponsorship') ||
      normalizedContext.includes('patrocinio')
    ) && (
      normalizedContext.includes('require') ||
      normalizedContext.includes('necesit') ||
      normalizedContext.includes('requier')
    );

    return asksIfHasVisa || asksSponsorshipRequirement;
  }

  async getVisibleLinkedInDropdownOptions() {
    const options = await this.page.$$('[role="option"], .artdeco-dropdown__item, .basic-typeahead__selectable');
    const visibleOptions = [];

    for (const option of options) {
      if (await option.isVisible().catch(() => false)) {
        const text = (await option.textContent().catch(() => '') || '').trim();
        if (text) {
          visibleOptions.push({
            option,
            text,
            normalized: this.normalizeConfirmationText(text)
          });
        }
      }
    }

    return visibleOptions;
  }

  async selectLinkedInDropdownWithKeyboard(dropdown, { preferredKey = null } = {}) {
    await dropdown.click().catch(() => null);
    await dropdown.focus().catch(() => null);
    await this.page.waitForTimeout(300);

    const candidateKeys = [];
    if (preferredKey) candidateKeys.push(preferredKey);
    if (preferredKey === 's') candidateKeys.push('y');
    if (preferredKey === 'y') candidateKeys.push('s');

    for (const key of [...new Set(candidateKeys)]) {
      await dropdown.click().catch(() => null);
      await dropdown.focus().catch(() => null);
      await this.page.waitForTimeout(250);
      await this.page.keyboard.press(key).catch(() => null);
      await this.page.waitForTimeout(200);
      await this.page.keyboard.press('Enter').catch(() => null);
      await this.page.waitForTimeout(700);

      const afterKeyLabel = await this.getButtonLabel(dropdown);
      if (afterKeyLabel && !this.isPlaceholderDropdownLabel(afterKeyLabel)) return true;
    }

    if (!candidateKeys.length) {
      await this.page.keyboard.press('ArrowDown').catch(() => null);
      await this.page.keyboard.press('Enter').catch(() => null);
      await this.page.waitForTimeout(700);

      const afterKeyboardLabel = await this.getButtonLabel(dropdown);
      if (afterKeyboardLabel && !this.isPlaceholderDropdownLabel(afterKeyboardLabel)) return true;
    }

    await dropdown.click().catch(() => null);
    await dropdown.focus().catch(() => null);
    await this.page.waitForTimeout(300);
    await this.page.keyboard.press('ArrowDown').catch(() => null);
    await this.page.keyboard.press('ArrowDown').catch(() => null);
    await this.page.keyboard.press('Enter').catch(() => null);
    await this.page.waitForTimeout(700);

    const afterArrowFallbackLabel = await this.getButtonLabel(dropdown);
    return afterArrowFallbackLabel && !this.isPlaceholderDropdownLabel(afterArrowFallbackLabel);
  }

  async selectLinkedInDropdownOptionByText(dropdown, { affirmative = true, patterns = null } = {}) {
    await dropdown.click().catch(() => null);
    await this.page.waitForTimeout(500);

    const clickedByDom = await this.page.evaluate(({ affirmative, patterns }) => {
      const normalize = value => String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const isVisible = el => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          rect.width > 0 &&
          rect.height > 0;
      };
      const matches = text => {
        const normalized = normalize(text);
        if (!normalized || normalized.length > 120) return false;
        if (Array.isArray(patterns) && patterns.length) {
          return patterns.some(pattern => normalized.includes(normalize(pattern)));
        }
        if (affirmative) {
          return normalized === 'si' ||
            normalized === 'yes' ||
            normalized.startsWith('si,') ||
            normalized.startsWith('yes,') ||
            normalized.startsWith('si ') ||
            normalized.startsWith('yes ');
        }
        return normalized === 'no' ||
          normalized.startsWith('no,') ||
          normalized.startsWith('no ');
      };
      const optionSelectors = '[role="option"], .artdeco-dropdown__item, .basic-typeahead__selectable, li, button';
      const candidates = Array.from(document.querySelectorAll(optionSelectors))
        .filter(isVisible)
        .map(el => ({
          el,
          text: el.innerText || el.textContent || el.getAttribute('aria-label') || ''
        }))
        .filter(({ text }) => matches(text));

      const candidate = candidates.find(({ el }) => el.getAttribute('role') === 'option') || candidates[0];
      if (!candidate) return '';
      candidate.el.click();
      return candidate.text;
    }, {
      affirmative,
      patterns: Array.isArray(patterns) ? patterns.map(pattern => pattern.source || String(pattern)) : null
    }).catch(() => '');

    if (clickedByDom) {
      await this.page.waitForTimeout(700);
      const afterDomLabel = await this.getButtonLabel(dropdown);
      if (afterDomLabel && !this.isPlaceholderDropdownLabel(afterDomLabel)) return true;
    }

    const optionPatterns = patterns || (affirmative
      ? [/^\s*s[ií]\b/i, /^\s*yes\b/i]
      : [/^\s*no\b/i]);

    const selectors = [
      '[role="option"]',
      '[role="listbox"] [role="option"]',
      '.artdeco-dropdown__item',
      '.basic-typeahead__selectable',
      'li'
    ];

    for (const selector of selectors) {
      for (const pattern of optionPatterns) {
        const option = this.page.locator(selector).filter({ hasText: pattern }).first();
        if (await option.count().catch(() => 0)) {
          try {
            await option.click({ timeout: 2500, force: true });
            await this.page.waitForTimeout(700);
            const afterLabel = await this.getButtonLabel(dropdown);
            if (afterLabel && !this.isPlaceholderDropdownLabel(afterLabel)) return true;
          } catch (_) {}
        }
      }
    }

    return false;
  }

  async selectLinkedInDropdownOption(dropdown, chosen, { allowKeyboardFallback = false } = {}) {
    const clickOption = async (option) => {
      let clicked = false;

      try {
        await option.click({ timeout: 3000 });
        clicked = true;
      } catch (_) {
        const box = await option.boundingBox().catch(() => null);
        if (box) {
          await this.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => null);
          clicked = true;
        }
      }

      if (!clicked) return false;

      await this.page.waitForTimeout(700);
      const afterLabel = await this.getButtonLabel(dropdown);
      return afterLabel && !this.isPlaceholderDropdownLabel(afterLabel);
    };

    if (!chosen?.option) return false;
    if (await clickOption(chosen.option)) return true;

    await dropdown.click().catch(() => null);
    await this.page.waitForTimeout(300);

    const retryOptions = await this.getVisibleLinkedInDropdownOptions();
    const retryChosen = retryOptions.find(({ normalized }) => normalized === chosen.normalized) ||
      retryOptions.find(({ normalized }) => normalized.includes(chosen.normalized) || chosen.normalized.includes(normalized));

    if (retryChosen && await clickOption(retryChosen.option)) return true;

    if (!allowKeyboardFallback) return false;

    const wantsAffirmative = this.isAffirmativeOptionLabel(chosen.normalized);
    const wantsNegative = this.isNegativeOptionLabel(chosen.normalized);
    if ((wantsAffirmative || wantsNegative) && await this.selectLinkedInDropdownOptionByText(dropdown, { affirmative: wantsAffirmative })) {
      return true;
    }

    const preferredKey = this.isAffirmativeOptionLabel(chosen.normalized)
      ? 's'
      : this.isNegativeOptionLabel(chosen.normalized)
        ? 'n'
        : null;
    return await this.selectLinkedInDropdownWithKeyboard(dropdown, { preferredKey });
  }

  async getVisibleButtonLabels() {
    const activeModal = await this.getActiveEasyApplyRoot();
    const searchRoot = activeModal || this.page;
    const buttons = await searchRoot.$$('button');
    const labels = [];

    for (const btn of buttons) {
      const isVisible = await btn.isVisible().catch(() => false);
      if (!isVisible) continue;

      const label = await this.getButtonLabel(btn);
      if (label) labels.push(label);
    }

    return labels;
  }

  isEasyApplyLabel(label) {
    const normalizedLabel = String(label || '').toLowerCase();
    return normalizedLabel.includes('easy apply') ||
      normalizedLabel.includes('solicitud sencilla') ||
      normalizedLabel.includes('solicitar sencill') ||
      normalizedLabel.includes('solicitar facil') ||
      normalizedLabel.includes('solicitar fÃ¡cil');
  }

  async getEasyApplyButton(root = this.page) {
    const candidates = await root.$$('button, a[role="button"]');

    for (const candidate of candidates) {
      const label = await this.getButtonLabel(candidate);
      if (!this.isEasyApplyLabel(label)) continue;

      const isVisible = await candidate.isVisible().catch(() => false);
      const isDisabled = await candidate.isDisabled?.().catch(() => false) || false;
      if (isVisible && !isDisabled) return candidate;
    }

    return null;
  }

  async getLinkedInSearchResultCards() {
    const candidates = await this.page.$$('.base-search-card, .job-card-container, .jobs-search-results__list-item');
    const cards = [];
    const seenHrefs = new Set();

    for (const candidate of candidates) {
      const href = await candidate.evaluate(el => {
        const link = el.querySelector('a[href*="/jobs/view/"]');
        return link?.href || '';
      }).catch(() => '');
      const normalizedHref = String(href || '').replace(/[?#].*$/, '').replace(/\/$/, '');
      if (!normalizedHref.includes('/jobs/view/')) continue;
      if (seenHrefs.has(normalizedHref)) continue;
      seenHrefs.add(normalizedHref);
      cards.push(candidate);
    }

    return cards;
  }

  async getJobDetailsRoot() {
    const selectors = [
      '.jobs-search__job-details--container',
      '.jobs-search__job-details',
      '.jobs-details',
      '.jobs-details__main-content',
      '.job-view-layout',
      '[class*="jobs-search__job-details"]'
    ];

    for (const selector of selectors) {
      const root = await this.page.$(selector).catch(() => null);
      if (root && await root.isVisible().catch(() => false)) {
        return root;
      }
    }

    return null;
  }

  async getJobDetailsText(root = null) {
    const detailsRoot = root || await this.getJobDetailsRoot();
    if (!detailsRoot) {
      return await this.page.evaluate(() => (document.body?.innerText || document.body?.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
      ).catch(() => '');
    }

    return await detailsRoot.evaluate(el => (el.innerText || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
    ).catch(() => '');
  }

  isExternalLinkedInApplyText(text) {
    const normalizedText = String(text || '').toLowerCase();
    return normalizedText.includes('respuestas gestionadas fuera de linkedin') ||
      normalizedText.includes('gestionadas fuera de linkedin') ||
      normalizedText.includes('responses managed outside linkedin') ||
      normalizedText.includes('solicitar en el sitio web') ||
      normalizedText.includes('apply on company website');
  }

  isRelevantLinkedInSoftwareRole(title = '', cardText = '') {
    const text = this.normalizeConfirmationText(`${title} ${cardText}`);
    const positiveTerms = [
      'desarrollador',
      'developer',
      'software',
      'frontend',
      'front end',
      'backend',
      'back end',
      'full stack',
      'fullstack',
      'qa',
      'quality assurance',
      'calidad de producto',
      'automatizador',
      'automation',
      'tester',
      'testing',
      'data engineer',
      'data scientist',
      'data analyst',
      'analista de datos',
      'arquitecto de datos',
      'business intelligence',
      'inteligencia de negocios',
      'base de datos',
      'dba',
      'devops',
      'security analyst',
      'seguridad de aplicaciones',
      'cybersecurity',
      'ciberseguridad',
      'servicenow'
    ];
    const negativeTerms = [
      'mesera',
      'mesero',
      'teacher',
      'profesor',
      'sales representative',
      'bilingual sales',
      'asesor comercial',
      'asistente de operaciones',
      'compras',
      'global network partner',
      'auditoria',
      'auditoría',
      'compliance officer',
      'director tecnico',
      'director técnico',
      'travel advisor'
    ];

    const hasPositive = positiveTerms.some(term => text.includes(term));
    const hasNegative = negativeTerms.some(term => text.includes(term));
    return hasPositive && !hasNegative;
  }

  async clickVisibleButtonByText({ include, exclude = [] }) {
    const activeModal = await this.getActiveEasyApplyRoot();
    const searchRoot = activeModal || this.page;
    const buttons = await searchRoot.$$('button');
    const normalize = value => String(value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const includeTerms = include.map(normalize);
    const excludeTerms = exclude.map(normalize);

    for (const btn of buttons) {
      const text = String(await this.getButtonLabel(btn) || '')
        .replace(/\s+/g, ' ')
        .trim();
      const normalizedText = normalize(text);
      if (!normalizedText) continue;

      const matches = includeTerms.some(term => normalizedText.includes(term));
      const blocked = excludeTerms.some(term => normalizedText.includes(term));
      if (!matches || blocked) continue;

      const isVisible = await btn.isVisible().catch(() => false);
      const isDisabled = await btn.isDisabled().catch(() => true);
      if (!isVisible || isDisabled) continue;

      try {
        await btn.click({ timeout: 5000 });
      } catch (e) {
        const canFallbackToDomClick =
          e.message.includes('intercepts pointer events') ||
          e.message.includes('element is not stable') ||
          e.message.includes('Timeout');
        if (!canFallbackToDomClick) throw e;

        await btn.evaluate(button => button.click());
      }
      this.logger.debug(`   Click boton LinkedIn: ${text}`);
      await this.page.waitForTimeout(2500);
      return true;
    }

    return false;
  }

  async dismissLinkedInNestedConfirmation() {
    const normalizedText = await this.page.evaluate(() => (document.body?.innerText || document.body?.textContent || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    ).catch(() => '');

    const hasDeletePrompt = normalizedText.includes('eliminar de tu solicitud') ||
      normalizedText.includes('eliminar solicitud') ||
      normalizedText.includes('delete from your application') ||
      normalizedText.includes('remove from your application');
    if (!hasDeletePrompt) return false;

    const buttons = await this.page.$$('button');
    for (const btn of buttons) {
      const label = this.normalizeConfirmationText(await this.getButtonLabel(btn));
      if (!label || (!label.includes('cancel') && !label.includes('cancelar'))) continue;
      const isVisible = await btn.isVisible().catch(() => false);
      const isDisabled = await btn.isDisabled().catch(() => true);
      if (!isVisible || isDisabled) continue;

      await btn.click({ timeout: 3000 }).catch(async () => {
        await btn.evaluate(button => button.click()).catch(() => null);
      });
      this.logger.debug('   Confirmacion de eliminar solicitud cancelada');
      await this.page.waitForTimeout(1000);
      return true;
    }

    await this.page.keyboard.press('Escape').catch(() => null);
    await this.page.waitForTimeout(1000);
    return true;
  }

  async getPageText() {
    return await this.page.evaluate(() => (document.body?.innerText || document.body?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
    ).catch(() => '');
  }

  normalizeConfirmationText(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  hasLinkedInSubmissionConfirmation(text, jobInfo = {}) {
    const normalizedText = String(text || '').toLowerCase();
    const asciiText = this.normalizeConfirmationText(text);
    const normalizedCompany = this.normalizeConfirmationText(jobInfo.company);
    const confirmationTerms = [
      'application sent',
      'application submitted',
      'your application was sent',
      'successfully applied',
      'solicitud enviada',
      'se ha enviado tu solicitud',
      'se envio tu solicitud',
      'tu solicitud se envio',
      'postulacion enviada',
      'aplicacion enviada'
    ];

    const hasConfirmation = confirmationTerms.some(term =>
      normalizedText.includes(term) || asciiText.includes(this.normalizeConfirmationText(term))
    );

    if (!hasConfirmation) return false;

    return !normalizedCompany || asciiText.includes(normalizedCompany);
  }

  async waitForLinkedInSubmissionConfirmation(jobInfo = {}, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const pageText = await this.getPageText();
      if (this.hasLinkedInSubmissionConfirmation(pageText, jobInfo)) {
        return true;
      }

      await this.page.waitForTimeout(1000);
    }

    return false;
  }

  async getActiveEasyApplyStepSignature() {
    const activeModal = await this.getActiveEasyApplyRoot();
    if (!activeModal) return '';

    return await activeModal.evaluate(el => {
      const text = (el.innerText || el.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      const progress = text.match(/\b\d{1,3}\s*%/)?.[0] || '';
      const requiredErrors = Array.from(el.querySelectorAll('[aria-invalid="true"], .artdeco-inline-feedback--error'))
        .map(node => (node.innerText || node.textContent || node.getAttribute('aria-label') || '').trim())
        .filter(Boolean)
        .join(' ');
      const buttons = Array.from(el.querySelectorAll('button'))
        .filter(button => {
          const style = window.getComputedStyle(button);
          const rect = button.getBoundingClientRect();
          return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        })
        .map(button => [
          button.innerText,
          button.textContent,
          button.getAttribute('aria-label'),
          button.disabled ? 'disabled' : 'enabled'
        ].filter(Boolean).join(' '))
        .join(' | ');
      return [progress, text.slice(0, 500), requiredErrors, buttons].join(' || ');
    }).catch(() => '');
  }

  formatAutomationError(error) {
    const message = String(error?.message || error || '');
    if (message.includes('intercepts pointer events')) {
      return 'button click blocked by LinkedIn modal overlay';
    }
    if (message.includes('Execution context was destroyed')) {
      return 'LinkedIn refreshed the page while processing';
    }
    if (message.includes('Timeout')) {
      return message.split('\n')[0];
    }
    return message.split('\n')[0] || 'unknown automation error';
  }

  async submitLinkedInEasyApply(jobInfo = {}) {
    this.lastSubmitAttemptReason = 'no submit button found after completing form';
    
    const submitLabels = [
      'submit application',
      'submit',
      'send application',
      'enviar solicitud',
      'enviar aplicaci',
      'enviar aplicacion',
      'enviar'
    ];
    
    const nextLabels = [
      'next',
      'siguiente',
      'continue',
      'continuar',
      'sig',
      'adelante'
    ];
    
    const reviewLabels = [
      'review',
      'revise',
      'revisar'
    ];
    
    const excludedLabels = [
      'save',
      'guardar',
      'discard',
      'descartar',
      'cancel',
      'cancelar',
      'close',
      'cerrar'
    ];

    let nestedConfirmationDismissals = 0;

    // Iterar hasta 8 pasos (mÃ¡s que suficiente para cualquier formulario)
    for (let step = 0; step < 8; step++) {
      // 1. Primero llenar los campos del paso actual
      this.logger.debug(`   Completando paso LinkedIn ${step}`);
      // Crear answerEngine local si no existe
      const ae = new AnswerEngine(this.config);
      await this.fillForm({ answerEngine: ae, submit: false }); // Usar fillForm que tiene la detecciÃ³n de CV
      await this.page.waitForTimeout(500);
      if (await this.dismissLinkedInNestedConfirmation()) {
        nestedConfirmationDismissals++;
        if (nestedConfirmationDismissals >= 2) {
          this.lastSubmitAttemptReason = 'nested LinkedIn confirmation prevented form progress';
          return false;
        }
        continue;
      }
      
      // 2. Buscar botÃ³n de ENVIAR
      const submitted = await this.clickVisibleButtonByText({
        include: submitLabels,
        exclude: excludedLabels
      });
      if (submitted) {
        this.logger.debug('   âœ… BotÃ³n de enviar clickeado');
        const confirmed = await this.waitForLinkedInSubmissionConfirmation(jobInfo);
        if (!confirmed) {
          this.lastSubmitAttemptReason = 'submit clicked but LinkedIn confirmation not detected';
        }
        return confirmed;
      }
      
      // 3. Buscar botÃ³n de REVISAR (significa que es el paso de revisiÃ³n, despuÃ©s viene enviar)
      const beforeReviewSignature = await this.getActiveEasyApplyStepSignature();
      const reviewClicked = await this.clickVisibleButtonByText({
        include: reviewLabels,
        exclude: excludedLabels
      });
      if (reviewClicked) {
        const afterReviewSignature = await this.getActiveEasyApplyStepSignature();
        if (beforeReviewSignature && beforeReviewSignature === afterReviewSignature) {
          if (await this.dismissLinkedInNestedConfirmation()) {
            nestedConfirmationDismissals++;
            if (nestedConfirmationDismissals >= 2) {
              this.lastSubmitAttemptReason = 'nested LinkedIn confirmation prevented form progress';
              return false;
            }
            continue;
          }
          this.lastSubmitAttemptReason = 'review button clicked but LinkedIn form did not advance';
          return false;
        }
        this.logger.debug('   Boton revisar clickeado, esperando siguiente paso...');
        // DespuÃ©s de revisar, el siguiente paso deberÃ­a tener el botÃ³n de enviar
        continue;
      }
      
      // 4. Buscar botÃ³n de SIGUIENTE
      const beforeNextSignature = await this.getActiveEasyApplyStepSignature();
      const advanced = await this.clickVisibleButtonByText({
        include: nextLabels,
        exclude: [...excludedLabels, ...submitLabels, ...reviewLabels]
      });
      if (advanced) {
        const afterNextSignature = await this.getActiveEasyApplyStepSignature();
        if (beforeNextSignature && beforeNextSignature === afterNextSignature) {
          if (await this.dismissLinkedInNestedConfirmation()) {
            nestedConfirmationDismissals++;
            if (nestedConfirmationDismissals >= 2) {
              this.lastSubmitAttemptReason = 'nested LinkedIn confirmation prevented form progress';
              return false;
            }
            continue;
          }
          this.lastSubmitAttemptReason = 'next button clicked but LinkedIn form did not advance';
          return false;
        }
        this.logger.debug(`   Paso ${step}: Siguiente clickeado`);
        continue;
      }
      
      this.logger.debug(`   No se encontro boton de avance/envio en el paso ${step}`);
      return false;
    }

    return false;
  }

  /**
   * Sube el CV en el paso actual - VERSIÃ“N SIMPLIFICADA
   */
  async uploadCVOnCurrentStep() {
    const cvInfo = this.cvManager.getCV(this.currentJobDetailsText || '');
    if (!cvInfo.exists) {
      this.logger.debug('   âš ï¸ No hay CV configurado');
      return false;
    }

    try {
      this.logger.debug('   ðŸ“„ Subiendo CV...');

      // ========== ESTRATEGIA 1: FILE CHOOSER DIALOG ==========
      // Playwright puede manejar el dialog de selecciÃ³n de archivo
      const fileAccepted = await new Promise(async (resolve) => {
        let resolved = false;
        
        const handleFileChooser = async (fileChooser) => {
          if (resolved) return;
          
          this.logger.debug('   ðŸ“„ Dialog de archivo abierto, aceptando...');
          await fileChooser.setFiles(cvInfo.path);
          resolved = true;
        };
        
        this.page.on('filechooser', handleFileChooser);
        
        // Buscar y clickear algo que abra el file chooser
        const triggers = [
          'button:has-text("Cargar currículum")',
          'button:has-text("Cargar currículo")',
          'button:has-text("Cargar resume")',
          'button:has-text("Upload resume")',
          'button:has-text("Elegir un archivo")',
          'button:has-text("Elegir")',
          'button:has-text("Elige")',
          'button:has-text("Choose")',
          'a:has-text("Elegir")',
          '[data-test-id*="upload"]',
          'label:has-text("Elige")'
        ];
        
        for (const selector of triggers) {
          const el = await this.page.$(selector);
          if (el) {
            try {
              const isVis = await el.isVisible().catch(() => false);
              if (isVis) {
                const txt = await el.textContent().catch(() => '');
                this.logger.debug(`   ðŸ“„ Click trigger: "${txt.slice(0,30)}"`);
                await el.click();
                await this.page.waitForTimeout(2000);
                break;
              }
            } catch(e) {}
          }
        }
        
        // Esperar un poco para el dialog
        await this.page.waitForTimeout(1500);
        
        // Cleanup
        this.page.off('filechooser', handleFileChooser);
        
        resolve(resolved);
      });

      if (fileAccepted) {
        this.logger.debug('   ðŸ“„ âœ… CV subido via file chooser');
        return true;
      }

      // ========== ESTRATEGIA 2: INPUT DIRECTO ==========
      const inputs = await this.page.$$('input[type="file"]');
      this.logger.debug(`   ðŸ“„ ${inputs.length} inputs file hallados`);
      
      for (const input of inputs) {
        try {
          const vis = await input.isVisible().catch(() => false);
          this.logger.debug(`   ðŸ“„ Input visible: ${vis}`);
          await input.setInputFiles(cvInfo.path);
          await this.page.waitForTimeout(2000);
          this.logger.debug('   ðŸ“„ âœ… Subido al input');
          return true;
        } catch(e) {
          this.logger.debug(`   ðŸ“„ Error: ${e.message}`);
        }
      }

      // ========== ESTRATEGIA 3: BUSCAR CUALQUIER COSA CLICKABLE ==========
      this.logger.debug('   ðŸ“„ Buscando elementos clickeables...');
      const clickables = await this.page.evaluate(() => {
        const all = document.querySelectorAll('button, a, label, [role="button"]');
        const found = [];
        for (const el of all) {
          const txt = (el.innerText || '').toLowerCase();
          const cls = el.className || '';
          if (txt.includes('elige') || txt.includes('archivo') || txt.includes('choose') || 
              txt.includes('subir') || txt.includes('upload') || txt.includes('adjunt')) {
            found.push({ tag: el.tagName, text: txt.slice(0, 40), class: cls.slice(0, 20) });
          }
        }
        return found;
      });
      
      this.logger.debug(`   ðŸ“„ Clickables: ${JSON.stringify(clickables)}`);
      
      // Click en lo que parezca
      for (const c of clickables) {
        const el = await this.page.$(`${c.tag.toLowerCase()}:has-text("${c.text.slice(0, 15)}")`);
        if (el) {
          try {
            await el.click();
            await this.page.waitForTimeout(2000);
            
            // Intentar inputs despuÃ©s
            const inputs2 = await this.page.$$('input[type="file"]');
            for (const inp of inputs2) {
              const vis2 = await inp.isVisible().catch(() => false);
              if (vis2) {
                await inp.setInputFiles(cvInfo.path);
                this.logger.debug('   ðŸ“„ âœ… Subido despuÃ©s de click');
                return true;
              }
            }
          } catch(e) {}
        }
      }

    } catch(e) {
      this.logger.debug('   âš ï¸ Error: ' + e.message);
    }
    
    this.logger.debug('   ðŸ“„ No se pudo subir CV');
    return false;
  }

  /**
   * Llena los campos del paso actual del formulario
   */
  async fillFormFieldsOnCurrentStep() {
    const answerEngine = new AnswerEngine(this.config);
    const profile = answerEngine.getProfileSnapshot();

    // 0. DETECTAR EL TÃTULO DEL MODAL ENTERO
    const modalText = await this.page.evaluate(() => {
      const modal = document.querySelector('.artdeco-modal, .jobs-easy-apply-modal');
      if (!modal) return '';
      return (modal.innerText || '').toLowerCase().slice(0, 200);
    });
    this.logger.debug(`   ðŸ“„ Modal text: ${modalText.slice(0, 50)}...`);
    
    // 1. SI HAY "CURRICULUM" O "SUBIR" EN EL MODAL, SUBIR CV
    if (modalText.includes('curriculum') || modalText.includes('subir') || modalText.includes('resume')) {
      this.logger.debug('   ðŸ“„ Pasando a modo upload...');
      await this.uploadCVOnCurrentStep();
    }

    // 2. llenar los campos del perfil

    await this.page.evaluate((profile) => {
      const phone = profile.phone;
      const email = profile.email;
      const name = profile.name;
      const address = profile.location;
      const salary = profile.expectedSalary;
      const experience = profile.experienceYears;

      // Llenar TODOS los inputs visibles en el paso actual
      const inputs = document.querySelectorAll('input[type="text"], input[type="email"], input[type="tel"], input:not([type])');
      inputs.forEach(input => {
        const style = window.getComputedStyle(input);
        const rect = input.getBoundingClientRect();
        const isVisible = style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        if (!isVisible || input.disabled || input.readOnly) return;
        if (input.value && input.value.trim().length > 0) return;

        const fieldName = (input.name || '').toLowerCase();
        const fieldId = (input.id || '').toLowerCase();
        const fieldType = (input.type || 'text').toLowerCase();
        const fieldLabel = input.closest('label')?.innerText?.toLowerCase() || '';

        if (fieldType === 'tel' || fieldName.includes('phone') || fieldLabel.includes('phone')) {
          input.value = phone;
        } else if (fieldType === 'email' || fieldName.includes('email')) {
          input.value = email;
        } else if (fieldName.includes('name') || fieldId.includes('name') || fieldLabel.includes('name')) {
          input.value = name;
        } else if (fieldName.includes('location') || fieldName.includes('address') || fieldLabel.includes('location') || fieldLabel.includes('address') || fieldLabel.includes('ciudad')) {
          input.value = address;
        } else if (fieldName.includes('salary') || fieldName.includes('pay') || fieldLabel.includes('salary')) {
          input.value = salary;
        } else if (fieldName.includes('experience') || fieldName.includes('years') || fieldLabel.includes('experience')) {
          input.value = experience;
        } else {
          input.value = fieldType === 'number' ? experience : '';
        }

        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });

      // SELECTS - seleccionar primera opciÃ³n vÃ¡lida
      document.querySelectorAll('select').forEach(select => {
        const style = window.getComputedStyle(select);
        const rect = select.getBoundingClientRect();
        const isVisible = style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        if (!isVisible || select.disabled) return;
        if (select.value && select.value.trim().length > 0) return;
        
        // Seleccionar primera opciÃ³n que no sea placeholder/vacÃ­o
        const options = Array.from(select.options);
        for (const opt of options) {
          const optText = (opt.text || '').toLowerCase();
          const optValue = opt.value || '';
          if (optValue && !optText.includes('select') && !optText.includes('elegir') && !optText.includes('choose')) {
            select.value = optValue;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            break;
          }
        }
      });

      // Checkboxes - marcar todos
      document.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        const style = window.getComputedStyle(cb);
        const rect = cb.getBoundingClientRect();
        const isVisible = style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        if (isVisible && !cb.disabled) {
          try { cb.click(); } catch(e) {}
        }
      });

      // Radio buttons - seleccionar opciones favorables
      document.querySelectorAll('input[type="radio"]').forEach(rb => {
        const name = (rb.name || '').toLowerCase();
        if (name.includes('work') || name.includes('eligible') || name.includes('sponsor')) {
          const label = rb.closest('label');
          if (label && label.innerText.toLowerCase().includes('yes')) {
            rb.click();
          }
        }
      });
    }, profile);
  }
  
/**
    * Inicia sesiÃ³n en LinkedIn
    */
  async login() {
    const secrets = this.config.secrets?.linkedin;

    if (!this.browser) {
      await this.initBrowser({ headless: this.config.runtime?.loginHeadless ?? this.config.bot?.headless });
    }

    try {
      await this.page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await this.page.waitForTimeout(5000);

      let sessionState = await this.getLinkedInSessionState();
      if (sessionState.hasSession) {
        this.logger.success('Sesion de LinkedIn ya activa');
        return true;
      }

      if (!(await this.waitForManualVerificationIfNeeded())) {
        return false;
      }

      sessionState = await this.getLinkedInSessionState();
      if (!sessionState.hasSession) {
        let loginFormCompleted = false;

        if (secrets?.username && secrets?.password) {
          loginFormCompleted = await this.completeLoginForm(secrets);
        } else {
          this.logger.warning('Credenciales de LinkedIn no configuradas; abrimos login manual.');
          this.logger.info('   Completa el login en la ventana visible. La sesion queda guardada para este usuario.');
          if (this._activeHeadless) {
            await this.reopenVisibleLogin();
          }
          loginFormCompleted = await this.waitForManualLogin();
        }

        if (!loginFormCompleted) {
          return false;
        }
      }

      if (!(await this.waitForManualVerificationIfNeeded())) {
        return false;
      }

      await this.page.goto('https://www.linkedin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await this.page.waitForTimeout(5000);

      sessionState = await this.getLinkedInSessionState();
      if (!sessionState.hasSession) {
        this.logger.warning(`No se pudo confirmar sesion activa. URL: ${sessionState.currentUrl}`);
        await this.captureDebugScreenshot('linkedin-login-not-confirmed');
        return false;
      }

      this.logger.success('Sesion de LinkedIn iniciada');
      return true;
    } catch (e) {
      this.logger.error(`Error al iniciar sesion: ${e.message}`);
      await this.captureDebugScreenshot('linkedin-login-error');
      return false;
    }
  }

  /**
   * Busca ofertas de trabajo
   */
  async search(searchConfig) {
    const jobs = [];
    
    if (!this.browser) {
      const loggedIn = await this.login();
      if (!loggedIn) return jobs;
    }
    
    const keywords = searchConfig.keywords || [];
    const location = searchConfig.location || '';
    
    for (const keyword of keywords) {
      try {
        // Construir URL
        let url = `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(keyword)}`;
        
        if (location) {
          url += `&location=${encodeURIComponent(location)}`;
        }
        
        if (searchConfig.easy_apply_only) {
          url += '&f_AL=true'; // Easy Apply filter
        }
        
        await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await this.page.waitForTimeout(3000);
        
        // Debug: guardar screenshot
        await this.page.screenshot({ path: 'data/debug-linkedin.png' });
        
        // Extraer ofertas - intentar mÃºltiples selectores
        let jobCards = await this.page.$$('.job-card-container');
        if (jobCards.length === 0) {
          jobCards = await this.page.$$('.jobs-search-results__list-item');
        }
        if (jobCards.length === 0) {
          jobCards = await this.page.$$('[data-job-id]');
        }
        
        this.logger.debug(`ðŸ” DEBUG: Encontrados ${jobCards.length} elementos de trabajo`);
        
        for (const card of jobCards) {
          try {
            // Extraer el texto completo del card
            const cardText = await card.textContent();
            
            // Buscar tÃ­tulo - LinkedIn usa varios selectores
            const titleEl = await card.$('.job-card-list__title, .artdeco-entity-lockup__title, [class*="title"]');
            const companyEl = await card.$('.job-card-container__company-name, .artdeco-entity-lockup__subtitle, [class*="company"]');
            const locationEl = await card.$('.job-card-container__metadata-item, [class*="location"]');
            const linkEl = await card.$('a');
            
            const title = titleEl ? (await titleEl.textContent()).trim() : '';
            
            if (title && title.length > 3) {
              const company = companyEl ? (await companyEl.textContent()).trim() : 'N/A';
              const location = locationEl ? (await locationEl.textContent()).trim() : 'N/A';
              const href = linkEl ? await linkEl.getAttribute('href') : '';
              
              this.logger.debug(`ðŸ” JOB: ${title} - ${company}`);
              
              jobs.push({
                platform: 'linkedin',
                title,
                company: company || 'N/A',
                location: location || 'N/A',
                url: href || '',
                easy_apply: true
              });
            }
          } catch (e) {
            // Skip individual errors
          }
        }
        
      } catch (e) {
        this.logger.error(`Error buscando ${keyword}: ${e.message}`);
      }
    }
    
    this.logger.info(`ðŸ” LinkedIn: ${jobs.length} ofertas encontradas`);
    return jobs;
  }
  
  /**
   * Aplica automÃ¡ticamente a ofertas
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
    const secrets = this.config.secrets?.linkedin;
    
    if (!this.browser) {
      await this.initBrowser();
    }
    
    this._keepOpen = keepOpen;
    this.logger.info('LinkedIn: verificando sesion...');
    
    let applied = 0;
    // Delay mÃ¡s corto - 15 segundos
    const delay = 15000;
    
    // Ir a la pÃ¡gina principal de LinkedIn
    await this.page.goto('https://www.linkedin.com/', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await this.page.waitForTimeout(5000);
    
    let sessionState = await this.getLinkedInSessionState();
    this.logger.debug(`   URL actual: ${sessionState.currentUrl}`);

    if (!sessionState.hasSession) {
      this.logger.info('LinkedIn: sesion no activa; iniciando login...');
      const loggedIn = await this.login();
      if (!loggedIn) {
        this.logger.warning('   No se pudo iniciar sesion en LinkedIn; se detiene LinkedIn para evitar navegar jobs sin sesion.');
        return applied;
      }
    }
    
// Ahora ir a bÃºsqueda de trabalhos - primero verificar sesiÃ³n en homepage
    this.logger.debug('LinkedIn: navegando a pagina principal');
    await this.page.goto('https://www.linkedin.com/', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await this.page.waitForTimeout(5000);
    
    sessionState = await this.getLinkedInSessionState();
    this.logger.debug(`   URL: ${sessionState.currentUrl.substring(0, 50)}`);
    this.logger.debug(`   Has session: ${sessionState.hasSession}`);
    this.logger.debug(`   Is login page: ${sessionState.isLoginPage}`);

    if (!sessionState.hasSession) {
      this.logger.info('LinkedIn: sesion no activa; iniciando login...');
      const loggedIn = await this.login();
      if (!loggedIn) {
        this.logger.warning('   No se pudo iniciar sesion en LinkedIn; se detiene LinkedIn para evitar navegar jobs sin sesion.');
        return applied;
      }
    } else {
      this.logger.success('LinkedIn: sesion activa');
    }
    
    const makeSearchUrl = ({ keywords, location = 'Quito, Ecuador', remote = false, time = 'r86400' }) => {
      const params = new URLSearchParams({
        f_AL: 'true',
        keywords,
        location
      });
      if (time) params.set('f_TPR', time);
      if (remote) params.set('f_WT', '2');
      return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
    };

    const searchUrls = [
      { label: 'Quito Full Stack 24h', url: makeSearchUrl({ keywords: 'Full Stack Developer' }) },
      { label: 'Remoto desde Quito Full Stack 24h', url: makeSearchUrl({ keywords: 'Full Stack Developer', location: 'Ecuador', remote: true }) },
      { label: 'Quito Software Developer 24h', url: makeSearchUrl({ keywords: 'Software Developer' }) },
      { label: 'Quito Frontend Developer 24h', url: makeSearchUrl({ keywords: 'Frontend Developer' }) },
      { label: 'Quito Backend Developer 24h', url: makeSearchUrl({ keywords: 'Backend Developer' }) },
      { label: 'Ecuador QA 24h', url: makeSearchUrl({ keywords: 'QA Analyst', location: 'Ecuador' }) },
      { label: 'Ecuador Data Analyst 24h', url: makeSearchUrl({ keywords: 'Data Analyst', location: 'Ecuador' }) },
      { label: 'Ecuador QA Engineer 7 dias', url: makeSearchUrl({ keywords: 'QA Engineer', location: 'Ecuador', time: 'r604800' }) },
      { label: 'Ecuador QA Automation 7 dias', url: makeSearchUrl({ keywords: 'QA Automation', location: 'Ecuador', time: 'r604800' }) },
      { label: 'Ecuador Data Engineer 7 dias', url: makeSearchUrl({ keywords: 'Data Engineer', location: 'Ecuador', time: 'r604800' }) },
      { label: 'Ecuador Business Intelligence 7 dias', url: makeSearchUrl({ keywords: 'Business Intelligence', location: 'Ecuador', time: 'r604800' }) },
      { label: 'Remoto desde Quito React 7 dias', url: makeSearchUrl({ keywords: 'React Developer', location: 'Ecuador', remote: true, time: 'r604800' }) },
      { label: 'Remoto desde Quito Angular 7 dias', url: makeSearchUrl({ keywords: 'Angular Developer', location: 'Ecuador', remote: true, time: 'r604800' }) },
      { label: 'Remoto desde Quito Node.js 7 dias', url: makeSearchUrl({ keywords: 'Node.js Developer', location: 'Ecuador', remote: true, time: 'r604800' }) },
      { label: 'Ecuador Desarrollador Full Stack 7 dias', url: makeSearchUrl({ keywords: 'Desarrollador Full Stack', location: 'Ecuador', time: 'r604800' }) },
      { label: 'Ecuador Desarrollador ultimos 7 dias', url: makeSearchUrl({ keywords: 'Desarrollador', location: 'Ecuador', time: 'r604800' }) }
    ];
    let searchUrlIndex = 0;

    const navigateToSearchUrl = async () => {
      const target = searchUrls[searchUrlIndex];
      this.logger.info(`LinkedIn: buscando ofertas (${target.label})...`);
      await this.page.goto(target.url, {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      });
      await this.page.waitForTimeout(10000);
      return target;
    };

    // Navegar a pagina de jobs con Easy Apply, ampliando progresivamente si faltan candidatas.
    await navigateToSearchUrl();
    
    // Verificar cuÃ¡ntos jobs hay en Ecuador
    let totalJobs = await this.page.$$('.base-search-card, .job-card-container');
    this.logger.debug(`   ðŸ” Jobs en Ecuador: ${totalJobs.length}`);
    
    // Si no hay jobs, buscar sin filtro de tiempo
    if (totalJobs.length < 5) {
      this.logger.debug('   ðŸ” Sin filtro de tiempo...');
      await this.page.goto('https://www.linkedin.com/jobs/search/?f_AL=true&f_G=EgAAAABnKjEwA%3D%3D&keywords=Full%20Stack%20Developer', {
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await this.page.waitForTimeout(10000);
      totalJobs = await this.page.$$('.base-search-card, .job-card-container');
      this.logger.debug(`   ðŸ” Jobs en Ecuador (sin tiempo): ${totalJobs.length}`);
    } 
    
    // EJECUTAR JAVASCRIPT PARA DEBUG - ver quÃ© hay realmente en la pÃ¡gina
    const pageDebug = await this.page.evaluate(() => {
      return {
        // Contar todos los elementos
        totalLi: document.querySelectorAll('li').length,
        totalDivs: document.querySelectorAll('div').length,
        totalButtons: document.querySelectorAll('button').length,
        totalAnchors: document.querySelectorAll('a').length,
        // Buscar elementos con clases relacionadas a jobs
        jobClasses: Array.from(document.querySelectorAll('[class]'))
          .map(el => el.className.toString())
          .filter(c => c.toLowerCase().includes('job') || c.toLowerCase().includes('card') || c.toLowerCase().includes('result'))
          .slice(0, 20),
        // Verificar si hay algÃºn contenido visible
        bodyText: document.body.innerText.substring(0, 500),
        // Buscar el contenedor de resultados
        resultsContainer: document.querySelector('.jobs-search-results-list, .jobs-search-results, #jobs-search-results') ? 'Found' : 'Not found'
      };
    });
    
    this.logger.debug(`   ðŸ” Debug: ${JSON.stringify(pageDebug)}`);
    
    // Tomar screenshot
    await this.page.screenshot({ path: 'data/linkedin-after-jobs.png' });
    
// Intentar esperar a que aparezcan los jobs con waitForSelector
    try {
      await this.page.waitForSelector('.job-card-container, .jobs-search-results__list-item, .base-search-card, [data-job-id]', { timeout: 20000 });
      this.logger.debug('   âœ… Jobs cargaron correctamente');
    } catch (e) {
      this.logger.debug('   âš ï¸ No se encontraron jobs con waitForSelector, continuando...');
    }
    
    // Obtener ofertas - ACTUALIZAR SELECTORES para la nueva versiÃ³n de LinkedIn
    let jobCards = await this.getLinkedInSearchResultCards();
    this.logger.debug(`   Selector .base-search-card: ${jobCards.length}`);
    
    if (jobCards.length === 0) {
      jobCards = await this.getLinkedInSearchResultCards();
      this.logger.debug(`   Selector .job-card-container: ${jobCards.length}`);
    }
    if (jobCards.length === 0) {
      jobCards = await this.getLinkedInSearchResultCards();
      this.logger.debug(`   Selector .jobs-search__results-list > li: ${jobCards.length}`);
    }
    if (jobCards.length === 0) {
      jobCards = await this.getLinkedInSearchResultCards();
      this.logger.debug(`   Selector .jobs-search-results__list-item: ${jobCards.length}`);
    }
    if (jobCards.length === 0) {
      jobCards = await this.getLinkedInSearchResultCards();
      this.logger.debug(`   Selector [data-job-id]: ${jobCards.length}`);
    }
    
    // Si todavÃ­a no hay, buscar todos los elementos con clase relacionada a trabajo
    if (jobCards.length === 0) {
      jobCards = await this.getLinkedInSearchResultCards();
      this.logger.debug(`   Selector .jobs-search__results-list li: ${jobCards.length}`);
    }
    
    this.logger.debug(`ðŸ” DEBUG TOTAL: Encontrados ${jobCards.length} job cards`);
    
    // Si todavÃ­a no hay jobs, intentar con bÃºsqueda diferente
    if (jobCards.length === 0) {
      this.logger.debug('   ðŸ”„ Intentando con URL alternativa...');
      await this.page.goto('https://www.linkedin.com/jobs/', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await this.page.waitForTimeout(10000);
      
      const pageTitle2 = await this.page.title();
      this.logger.debug(`LinkedIn: pagina jobs: ${pageTitle2}`);
      
      jobCards = await this.getLinkedInSearchResultCards();
      this.logger.debug(`ðŸ” DEBUG (Jobs page): Encontrados ${jobCards.length} job cards`);
    }
    
    // Si no hay suficientes, buscar mÃ¡s con scroll
    if (jobCards.length < maxCount) {
      await this.page.evaluate(() => window.scrollTo(0, 2000));
      await this.page.waitForTimeout(3000);
      jobCards = await this.getLinkedInSearchResultCards();
    }
    
    this.logger.info(`LinkedIn: ${jobCards.length} tarjetas candidatas; objetivo ${maxCount} envio(s)`);
    const loadNextSearchBatch = async () => {
      searchUrlIndex++;
      while (searchUrlIndex < searchUrls.length) {
        const target = await navigateToSearchUrl();
        try {
          await this.page.waitForSelector('.job-card-container, .jobs-search-results__list-item, .base-search-card, [data-job-id]', { timeout: 20000 });
        } catch (_) {}

        let nextCards = await this.getLinkedInSearchResultCards();
        if (nextCards.length < maxCount) {
          await this.page.evaluate(() => window.scrollTo(0, 2000)).catch(() => {});
          await this.page.waitForTimeout(3000);
          nextCards = await this.getLinkedInSearchResultCards();
        }

        this.logger.info(`LinkedIn: ${nextCards.length} tarjetas candidatas en busqueda adicional (${target.label})`);
        if (nextCards.length) return nextCards;
        searchUrlIndex++;
      }

      return [];
    };
    
    let applyCount = 0;
    let cardIndex = 0;
    let reviewedCount = 0;
    let skippedCount = 0;
    const seenJobKeys = new Set();
    
    while (applyCount < maxCount) {
      if (cardIndex >= jobCards.length) {
        const nextCards = await loadNextSearchBatch();
        if (!nextCards.length) break;
        jobCards = nextCards;
        cardIndex = 0;
        continue;
      }

      const card = jobCards[cardIndex];
      cardIndex++;
      
      try {
        // Extraer info desde la card actual, no desde todo el documento.
        const jobInfo = await card.evaluate(el => {
          const cleanText = text => String(text || '')
            .replace(/\s+/g, ' ')
            .replace(/\s+with verification$/i, '')
            .trim();
          const linkEl = el.querySelector('a[href*="/jobs/view/"], a.job-card-list__title--link, a.job-card-container__link, a.base-card__full-link, a.job-search-card__link');
          const titleEl = linkEl || el.querySelector('.job-card-list__title, .artdeco-entity-lockup__title, .base-search-card__title, .job-card__title, h3');
          const companyEl = el.querySelector('.artdeco-entity-lockup__subtitle, .job-card-container__company-name, .base-search-card__subtitle, .job-card__company, .job-card__subtitle');

          let title = titleEl ? cleanText(titleEl.innerText) : '';
          let company = companyEl ? cleanText(companyEl.innerText) : '';
          const href = linkEl ? linkEl.href : '';
          const cardText = el.innerText || '';

          // Limpiar titulos repetidos
          if (company && title.includes(company)) {
            title = title.replace(company, '').trim();
          }

          const repeatedTitle = title.match(/^(.+)\s+\1$/i);
          if (repeatedTitle) {
            title = repeatedTitle[1].trim();
          }

          return { title, company, href, cardText };
        });

        const title = jobInfo.title || 'Unknown';
        const company = jobInfo.company || 'Unknown';
        const normalizedTitle = title.toLowerCase();
        const normalizedCardText = (jobInfo.cardText || '').toLowerCase();
        const normalizedJobUrl = String(jobInfo.href || '').replace(/[?#].*$/, '').replace(/\/$/, '');
        const jobKey = normalizedJobUrl || this.normalizeConfirmationText(`${title} @ ${company}`);

        if (jobKey && seenJobKeys.has(jobKey)) {
          this.logger.info(`   Omitida duplicada: ${title} @ ${company}`);
          continue;
        }
        if (jobKey) seenJobKeys.add(jobKey);
        reviewedCount++;

        if (
          !title ||
          title === 'Unknown' ||
          company === 'Unknown' ||
          !jobInfo.href.includes('/jobs/view/') ||
          normalizedTitle.includes('mira empleos') ||
          normalizedTitle.includes('mira una comparaci') ||
          normalizedTitle.includes('comparaci') ||
          normalizedTitle.includes('mejores solicitantes') ||
          normalizedTitle.includes('job alert') ||
          normalizedTitle.includes('crear alerta') ||
          normalizedCardText.includes('reactivar premium') ||
          normalizedCardText.includes('accede a informaci')
        ) {
          this.logger.info(`   Omitida antes de abrir: tarjeta no valida | title="${title}" | company="${company}"`);
          skippedCount++;
          continue;
        }

        if (!this.isRelevantLinkedInSoftwareRole(title, jobInfo.cardText || '')) {
          this.logger.info(`   Omitida por relevancia: ${title} @ ${company}`);
          skippedCount++;
          continue;
        }

        // Extraer la URL del trabajo ANTES de hacer click
        const jobUrl = jobInfo.href;

        // CERRAR CUALQUIER MODAL QUE BLOQUEE LA PÃGINA antes de hacer click
        await this.closeLinkedInModal();
        await this.page.waitForTimeout(1000);
        
        // Hacer click en el tÃ­tulo del trabajo para abrir el panel lateral
        // Usar evaluate para hacer click mÃ¡s fiable
        await card.evaluate(el => {
          const link = el.querySelector('a.base-card__full-link, a.job-search-card__link, .base-search-card a, a[data-job-id]');
          if (link) link.click();
          else el.click();
        });
        
        // Esperar a que el panel de detalles cargue
        await this.page.waitForTimeout(4000);
        
        // Esperar a que el panel de detalles cargue - LinkedIn es lento
        await this.page.waitForTimeout(5000);
        
        // Scroll un poco para asegurar que el contenido cargue
        await this.page.evaluate(() => window.scrollTo(0, 300));
        await this.page.waitForTimeout(2000);

        const jobDetailsRoot = await this.getJobDetailsRoot();
        const jobDetailsText = await this.getJobDetailsText(jobDetailsRoot);
        this.currentJobDetailsText = [title, company, jobDetailsText].filter(Boolean).join(' ');
        if (this.isExternalLinkedInApplyText(jobDetailsText)) {
          this.logger.info(`   Omitida antes de aplicar: postulacion gestionada fuera de LinkedIn | ${title} @ ${company}`);
          skippedCount++;
          continue;
        }
        
        // Solo postular ofertas Easy Apply / Solicitud sencilla dentro de LinkedIn.
        let applyButton = await this.getEasyApplyButton(jobDetailsRoot || this.page);
        if (!applyButton) {
          this.logger.info(`   Omitida antes de aplicar: no es Easy Apply / Solicitud sencilla dentro de LinkedIn | ${title} @ ${company}`);
          skippedCount++;
          continue;
        }

        this.logger.debug(`   Boton Easy Apply encontrado`);
        try {
          await applyButton.click();
          await this.page.waitForTimeout(2000);

          const easyApplyModal = await this.getActiveEasyApplyRoot();
          if (!easyApplyModal) {
            this.logger.warning(`   Omitida en automatico: ${title} @ ${company} - no se abrio el modal Easy Apply; posible oferta externa de LinkedIn`);
            skippedCount++;
            await this.closeLinkedInModal();
            await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
            await this.page.waitForTimeout(1000);
            jobCards = await this.getLinkedInSearchResultCards();
            cardIndex = Math.min(cardIndex, jobCards.length);
            continue;
          }

          this.logger.info(`ðŸ“ Aplicando: ${title} @ ${company}`);

          // NO llamar fillForm aquÃ­ - se llama dentro del loop de submitLinkedInEasyApply()
          // await this.fillForm({ answerEngine, submit: false });

          const submitDecision = await applicationPolicy.evaluateBeforeSubmit({
            page: this.page,
            platform: 'linkedin',
            mode,
            jobInfo: { title, company, url: jobUrl }
          });

          let status = 'pending_review';
          let statusReason = submitDecision.reason;
          if (submitDecision.allow) {
            try {
              const submitted = await this.submitLinkedInEasyApply({ title, company });
              if (submitted) {
                this.logger.info(`   Submit confirmado por LinkedIn para ${company}`);
                status = 'applied';
                statusReason = `confirmed by LinkedIn: ${company}`;
              } else {
                const visibleButtons = await this.getVisibleButtonLabels();
                await this.captureDebugScreenshot('linkedin-submit-not-found');
                const submitAttemptReason = this.lastSubmitAttemptReason || 'no submit button found after completing form';
                statusReason = visibleButtons.length
                  ? `${submitAttemptReason}; visible buttons: ${visibleButtons.slice(0, 6).join(' | ')}`
                  : `${submitAttemptReason}; no visible modal buttons detected`;
              }
            } catch (e) {
              statusReason = this.formatAutomationError(e);
              this.logger.warning(`   No se pudo enviar automaticamente: ${statusReason}`);
            }
          } else {
            this.logger.debug(`   No enviada automaticamente: ${submitDecision.reason}`);
          }

          if (status !== 'applied' && submitDecision.mode === APPLICATION_MODES.AUTOMATIC) {
            if (submitDecision.allow && statusReason === submitDecision.reason) {
              statusReason = 'no submit button found after completing form';
            }
            this.logger.warning(`   Omitida en automatico: ${title} @ ${company} - ${statusReason}`);
            skippedCount++;
            await this.closeLinkedInModal();
            await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
            await this.page.waitForTimeout(1000);
            jobCards = await this.getLinkedInSearchResultCards();
            cardIndex = Math.min(cardIndex, jobCards.length);
            continue;
          }

          // Registrar - usar la URL que ya guardamos antes
          const cvInfo = this.cvManager.getCV(this.currentJobDetailsText || '');

          this.tracker.addApplication(
            'linkedin',
            company,
            title,
            jobUrl,  // Ya tenemos la URL del trabajo
            status,
            cvInfo.path,
            statusReason
          );

          applyCount++;
          if (status === 'applied') {
            applied++;
            this.logger.success('   Aplicado!');
          } else {
            this.logger.warning(`   Requiere revision manual: ${statusReason}`);
            this._keepOpen = !this.config.bot?.headless;
            if (this.config.bot?.headless) {
              this.logger.warning('   Headless activo: no se puede mostrar la revision. Usa bot.headless=false si queres revisar en navegador.');
            }
            return applied;
          }

          // DespuÃ©s de aplicar, RECARGAR la pÃ¡gina completa para resetear el estado
          await this.closeLinkedInModal();
          await this.page.waitForTimeout(1000);

          // Recargar la busqueda activa para resetear el estado sin volver siempre a la primera query.
          await this.page.goto(searchUrls[searchUrlIndex]?.url || searchUrls[0].url, {
            waitUntil: 'domcontentloaded',
            timeout: 60000 
          });
          await this.page.waitForTimeout(10000);

          // Obtener los jobs de nuevo
          jobCards = await this.getLinkedInSearchResultCards();
        } catch (e) {
          const statusReason = this.formatAutomationError(e);
          const contextWasDestroyed = e.message.includes('Execution context was destroyed');
          const log = contextWasDestroyed ? this.logger.debug : this.logger.warning;
          log.call(this.logger, `   Error al aplicar ${title} @ ${company}: ${statusReason}`);
          skippedCount++;
          // Forzar cierre de modal
          await this.closeLinkedInModal();
          await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
          await this.page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
          await this.page.waitForTimeout(3000);
          // Re-obtener elementos
          jobCards = await this.getLinkedInSearchResultCards();
          cardIndex = Math.min(cardIndex, jobCards.length);
        }
        // Reducir delay - ahora es mÃ¡s rÃ¡pido
        await this.page.waitForTimeout(2000);
        
      } catch (e) {
        this.logger.warning(`   âš ï¸ Error procesando oferta: ${e.message}`);
        skippedCount++;
        await this.page.waitForTimeout(2000);
      }
    }

    this.logger.info(`LinkedIn: resumen ${reviewedCount} revisadas | ${applied} enviadas | ${skippedCount} omitidas`);
    
    // Cerrar navegador (o mantener abierto)
    await this.close(keepOpen);
    
    return applied;
  }
  
  /**
   * Llena el formulario de aplicaciÃ³n
   */
  async fillLinkedInRequiredFields(profile) {
    await this.page.evaluate((profile) => {
      const root = document.querySelector('.jobs-easy-apply-modal, .artdeco-modal') || document;
      const screeningProfile = profile.screeningProfile || {};
      const compensation = screeningProfile.compensation || {};
      const availability = screeningProfile.availability || {};
      const authorization = screeningProfile.authorization || {};
      const identity = screeningProfile.identity || screeningProfile.personal || {};
      const normalize = value => String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      const textareaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
      const experienceNumber = String(screeningProfile.experience?.default_years || profile.experienceYears || '2').match(/\d+/)?.[0] || '2';
      const salary = String(compensation.expected_monthly_usd || profile.expectedSalary || '1000').match(/\d+(\.\d+)?/)?.[0] || '1000';
      const minimumSalary = String(compensation.minimum_monthly_usd || profile.minimumSalary || salary).match(/\d+(\.\d+)?/)?.[0] || salary;
      const negotiableSalary = compensation.negotiable_answer || profile.negotiableSalary || `${salary} negociable`;
      const identityDocument = identity.national_id ||
        identity.identity_document ||
        identity.document_number ||
        identity.cedula ||
        profile.rawScreeningAnswers?.national_id ||
        profile.rawScreeningAnswers?.identity_document ||
        profile.rawScreeningAnswers?.cedula ||
        '';

      const isVisible = el => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          rect.width > 0 &&
          rect.height > 0;
      };

      const setValue = (field, value) => {
        const setter = field instanceof HTMLTextAreaElement
          ? textareaSetter
          : field instanceof HTMLSelectElement
            ? selectSetter
            : inputSetter;
        if (setter) setter.call(field, value);
        else field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        field.dispatchEvent(new Event('blur', { bubbles: true }));
      };

      const fieldContext = field => {
        const pieces = [
          field.getAttribute('aria-label'),
          field.getAttribute('placeholder'),
          field.name,
          field.id
        ];

        const describedBy = field.getAttribute('aria-describedby');
        if (describedBy) {
          for (const id of describedBy.split(/\s+/)) {
            const described = document.getElementById(id);
            if (described?.innerText) pieces.push(described.innerText);
          }
        }

        const container = field.closest([
          '.jobs-easy-apply-form-section__grouping',
          '.jobs-easy-apply-form-element',
          '.fb-dash-form-element',
          '.artdeco-text-input--container',
          '[data-test-form-element]',
          'fieldset',
          'label'
        ].join(', ')) || field.parentElement;

        if (container?.innerText) pieces.push(container.innerText);
        return normalize(pieces.filter(Boolean).join(' '));
      };

      const isExperienceContext = context => (
        context.includes('cuantos anos') ||
        context.includes('anos de experiencia') ||
        context.includes('years of experience') ||
        context.includes('experience') ||
        context.includes('experiencia') ||
        context.includes('llmops') ||
        context.includes('aws lambda') ||
        context.includes('genai') ||
        context.includes('patrones') ||
        context.includes('java') ||
        context.includes('python') ||
        context.includes('postgresql') ||
        context.includes('sql') ||
        context.includes('software') ||
        context.includes('desarrollo') ||
        context.includes('developer')
      );

      const isAvailabilityDaysContext = context => (
        ((context.includes('dias') || context.includes('days')) &&
          (
            context.includes('disponible') ||
            context.includes('available') ||
            context.includes('incorporacion') ||
            context.includes('incorporar') ||
            context.includes('start')
          )) ||
        (context.includes('disponibilidad') && (context.includes('empezar') || context.includes('trabajar') || context.includes('decimal') || context.includes('numero'))) ||
        (context.includes('availability') && (context.includes('start') || context.includes('working') || context.includes('decimal') || context.includes('number')))
      );

      const answerFor = (context, field) => {
        const type = normalize(field.type || field.tagName);
        if (context.includes('email') || context.includes('correo')) return profile.email;
        if (context.includes('phone') || context.includes('telefono') || context.includes('celular')) return profile.phone;
        if (context.includes('name') || context.includes('nombre')) return profile.name;
        if (isAvailabilityDaysContext(context)) return '1';
        if (
          context.includes('documento de identidad') ||
          context.includes('numero de documento') ||
          context.includes('document number') ||
          context.includes('identity document') ||
          context.includes('cedula')
        ) return identityDocument ? String(identityDocument) : '';
        if (
          context.includes('salary') ||
          context.includes('salario') ||
          context.includes('sueldo') ||
          context.includes('aspiracion salarial') ||
          context.includes('pretension salarial') ||
          context.includes('pretencion salarial') ||
          context.includes('expectativa salarial') ||
          context.includes('remuneracion') ||
          context.includes('monthly') ||
          context.includes('dolares') ||
          context.includes('usd')
        ) return context.includes('minim') || context.includes('minimum') ? minimumSalary : context.includes('negociable') || context.includes('negotiable') ? negotiableSalary : salary;
        if (
          type === 'number' ||
          isExperienceContext(context)
        ) return experienceNumber;
        if (
          context.includes('country') ||
          context.includes('pais') ||
          context.includes('residence') ||
          context.includes('residencia')
        ) return 'Ecuador';
        if (context.includes('city') || context.includes('ciudad') || context.includes('location') || context.includes('ubicacion')) return profile.location || screeningProfile.location?.remote_from || 'Quito, Ecuador';
        if (context.includes('available') || context.includes('disponibilidad') || context.includes('8 horas') || context.includes('40 horas') || context.includes('horario') || context.includes('schedule')) return availability.adapt_to_any_schedule || availability.full_time || 'Yes';
        if (context.includes('visa') && (context.includes('tienes') || context.includes('posees') || context.includes('have'))) return authorization.has_visa || 'No';
        if (context.includes('sponsorship') || context.includes('patrocinio')) return 'No';
        if (context.includes('relocation') || context.includes('reubicacion')) return authorization.can_relocate_if_company_supports_visa || 'Sí';
        if (context.includes('eligible') || context.includes('autorizacion') || context.includes('autorizado')) return authorization.authorized_ecuador || 'Sí';
        if (context.includes('linkedin')) return profile.linkedinUrl;
        if (field instanceof HTMLTextAreaElement) return profile.coverLetterEs || profile.coverLetterEn || 'Yes';
        return '';
      };

      for (const field of Array.from(root.querySelectorAll('input, textarea'))) {
        if (!isVisible(field) || field.disabled || field.readOnly) continue;
        const type = normalize(field.type || '');
        if (['hidden', 'file', 'submit', 'button', 'checkbox', 'radio'].includes(type)) continue;

        const context = fieldContext(field);
        const answer = answerFor(context, field);
        if (!answer) continue;

        const currentValue = String(field.value || '').trim();
        const mustUseConfiguredExperience = isExperienceContext(context) && answer === experienceNumber && currentValue !== answer;
        const shouldOverwrite =
          !currentValue ||
          mustUseConfiguredExperience ||
          (currentValue.includes('@') && answer !== profile.email) ||
          field.getAttribute('aria-invalid') === 'true' ||
          (field.required && context && currentValue !== answer && /numero|number|decimal|whole|opcion|valida|valid/.test(context));

        if (shouldOverwrite) {
          setValue(field, answer);
        }
      }

      for (const select of Array.from(root.querySelectorAll('select'))) {
        if (!isVisible(select) || select.disabled) continue;
        const context = fieldContext(select);
        const selectedText = normalize(select.selectedOptions?.[0]?.text || select.options?.[select.selectedIndex]?.text || '');
        const hasPlaceholderSelection =
          !select.value ||
          !String(select.value).trim() ||
          selectedText.includes('selecciona') ||
          selectedText.includes('select an option');
        if (!hasPlaceholderSelection && select.getAttribute('aria-invalid') !== 'true') continue;
        const options = Array.from(select.options).filter(option => option.value && !normalize(option.text).includes('selecciona'));
        if (!options.length) continue;
        const affirmativeOption = options.find(option => {
          const text = normalize(option.text);
          return text === 'yes' || text === 'si' || text.startsWith('yes ') || text.startsWith('si ');
        });
        const negativeOption = options.find(option => {
          const text = normalize(option.text);
          return text === 'no' || text.startsWith('no ');
        });
        const prefersYes =
          context.includes('disponibilidad') ||
          context.includes('available') ||
          context.includes('availability') ||
          context.includes('entiendo') ||
          context.includes('acepto') ||
          context.includes('abierto') ||
          context.includes('contrato') ||
          context.includes('prestacion') ||
          context.includes('servicios') ||
          context.includes('services') ||
          context.includes('invoice') ||
          context.includes('zona horaria') ||
          context.includes('festivos') ||
          context.includes('panama') ||
          context.includes('adaptarse') ||
          context.includes('genai') ||
          context.includes('patrones') ||
          context.includes('herramientas de ia') ||
          context.includes('ai tools') ||
          context.includes('resume in english') ||
          context.includes('cv in english') ||
          context.includes('english resume') ||
          context.includes('english cv') ||
          context.includes('submit your resume in english') ||
          context.includes('submitted your resume in english') ||
          context.includes('speaking with clients') ||
          context.includes('clients over the phone') ||
          context.includes('phone in english') ||
          context.includes('clientes por telefono') ||
          context.includes('eligible') ||
          context.includes('autorizacion') ||
          context.includes('autorizado');
        const prefersNo =
          (context.includes('visa') && (context.includes('tienes') || context.includes('posees') || context.includes('have') || context.includes('has'))) ||
          ((context.includes('sponsorship') || context.includes('patrocinio')) && (context.includes('require') || context.includes('necesit') || context.includes('requier'))) ||
          (context.includes('guayaquil') && context.includes('ciudad') && !context.includes('remoto'));
        const desired = context.includes('country') || context.includes('pais') || context.includes('residence')
          ? options.find(option => normalize(option.text).includes('ecuador'))
          : prefersNo
            ? negativeOption
            : prefersYes
            ? affirmativeOption
            : null;
        setValue(select, (desired || options[0]).value);
      }

      const radioGroups = new Map();
      for (const radio of Array.from(root.querySelectorAll('input[type="radio"]'))) {
        if (!isVisible(radio) || radio.disabled || radio.checked) continue;
        const key = radio.name || radio.id;
        if (!key || radioGroups.has(key)) continue;
        const selector = radio.name
          ? `input[type="radio"][name="${CSS.escape(radio.name)}"]`
          : `#${CSS.escape(radio.id)}`;
        const group = Array.from(root.querySelectorAll(selector)).filter(isVisible);
        const preferred = group.find(option => {
          const text = normalize(option.closest('label')?.innerText || option.parentElement?.innerText || option.value);
          return text.includes('yes') || text === 'si' || text.includes('si ');
        }) || group[0];
        if (preferred) {
          preferred.click();
          radioGroups.set(key, true);
        }
      }

      for (const checkbox of Array.from(root.querySelectorAll('input[type="checkbox"]'))) {
        if (isVisible(checkbox) && !checkbox.disabled && !checkbox.checked) {
          checkbox.click();
        }
      }
    }, profile);

    await this.fillLinkedInDropdownButtons(profile);
  }

  async fillLinkedInDropdownButtons(profile) {
    const dropdowns = await this.page.$$('.jobs-easy-apply-modal button, .artdeco-modal button');
    const seen = new Set();

    for (const dropdown of dropdowns) {
      const label = await this.getButtonLabel(dropdown);
      if (!this.isPlaceholderDropdownLabel(label)) continue;

      const context = await dropdown.evaluate(button => {
        const container = button.closest('.jobs-easy-apply-form-section__grouping, .jobs-easy-apply-form-element, .fb-dash-form-element, fieldset, [data-test-form-element]') || button.parentElement;
        const previousText = container?.previousElementSibling?.innerText || '';
        const parentText = container?.parentElement?.innerText || '';
        const ancestorText = [];
        let node = button.parentElement;
        for (let i = 0; node && i < 5; i += 1) {
          ancestorText.push(node.innerText || node.textContent || '');
          node = node.parentElement;
        }
        return [
          button.getAttribute('aria-label'),
          button.innerText,
          container?.innerText,
          previousText,
          parentText,
          ...ancestorText
        ].filter(Boolean).join(' ');
      }).catch(() => '');
      const normalizedContext = this.normalizeConfirmationText(context);
      const key = `${normalizedContext}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);

      await dropdown.click().catch(() => null);
      await this.page.waitForTimeout(500);

      const visibleOptions = await this.getVisibleLinkedInDropdownOptions();

      if (!visibleOptions.length) {
        if (this.isLikelyLinkedInYesNoDropdownContext(normalizedContext)) {
          const wantsNegative = this.isNegativeLinkedInYesNoDropdownContext(normalizedContext);
          const selectedByText = await this.selectLinkedInDropdownOptionByText(dropdown, { affirmative: !wantsNegative });
          const selectedWithKeyboard = selectedByText || await this.selectLinkedInDropdownWithKeyboard(dropdown, {
            preferredKey: this.isNegativeLinkedInYesNoDropdownContext(normalizedContext) ? 'n' : 's'
          });
          if (!selectedWithKeyboard) {
            this.logger.debug(`   No se encontraron opciones visibles para dropdown LinkedIn: ${label}`);
          }
        }
        continue;
      }

      let chosen = null;
      if (normalizedContext.includes('country') || normalizedContext.includes('pais') || normalizedContext.includes('residence') || normalizedContext.includes('residencia')) {
        chosen = visibleOptions.find(({ normalized }) => normalized.includes('ecuador'));
        if (await this.selectLinkedInDropdownOptionByText(dropdown, { patterns: [/ecuador/i] })) {
          continue;
        }
      } else if (this.isNegativeLinkedInYesNoDropdownContext(normalizedContext)) {
        chosen = visibleOptions.find(({ normalized }) => this.isNegativeOptionLabel(normalized));
      } else if (normalizedContext.includes('genai') || normalizedContext.includes('patrones')) {
        chosen = visibleOptions.find(({ normalized }) => normalized.includes('si') || normalized.includes('yes'));
      } else if (this.isLikelyLinkedInYesNoDropdownContext(normalizedContext)) {
        chosen = visibleOptions.find(({ normalized }) => this.isAffirmativeOptionLabel(normalized));
      }

      const hasYesNoOptions = visibleOptions.some(({ normalized }) => this.isAffirmativeOptionLabel(normalized)) &&
        visibleOptions.some(({ normalized }) => this.isNegativeOptionLabel(normalized));
      if (!chosen && hasYesNoOptions) {
        chosen = visibleOptions.find(({ normalized }) => this.isAffirmativeOptionLabel(normalized));
      }

      chosen = chosen || visibleOptions.find(({ normalized }) => !normalized.includes('selecciona')) || visibleOptions[0];
      const allowKeyboardFallback = visibleOptions.length <= 3 ||
        this.isAffirmativeOptionLabel(chosen.normalized) ||
        this.isLikelyLinkedInYesNoDropdownContext(normalizedContext);
      const selected = await this.selectLinkedInDropdownOption(dropdown, chosen, { allowKeyboardFallback });
      if (!selected) {
        this.logger.debug(`   No se pudo seleccionar dropdown LinkedIn: ${label} -> ${chosen.text}`);
      }
    }
  }

  async selectLinkedInResumeOnCurrentStep({ expanded = false } = {}) {
    const activeModal = await this.getActiveEasyApplyRoot();
    if (!activeModal) return false;

    const desiredCV = this.cvManager.getCV(this.currentJobDetailsText || '');
    const desiredFileName = this.normalizeConfirmationText(path.basename(desiredCV.path || ''));
    const resumeCandidates = [];
    const resumeRows = await activeModal.$$('li, label, [class*="resume"], [class*="document"], [class*="jobs-document"], [class*="jobs-resume"]')
      .catch(() => []);
    for (const row of resumeRows) {
      const rowText = this.normalizeConfirmationText(await row.evaluate(el => [
        el.innerText,
        el.textContent,
        el.getAttribute?.('aria-label'),
        el.getAttribute?.('title')
      ].filter(Boolean).join(' ')).catch(() => ''));
      if (!rowText.includes('.pdf') && !rowText.includes('curriculum') && !rowText.includes('resume') && !rowText.includes('cv')) continue;
      if (rowText.includes('mostrar') || rowText.includes('siguiente') || rowText.includes('volver') || rowText.includes('descartar')) continue;

      const box = await row.boundingBox().catch(() => null);
      if (!box || box.width < 80 || box.height < 20) continue;
      if (box.width > 900 || box.height > 180) continue;
      resumeCandidates.push({ row, rowText, box });
    }

    const preferredResume = desiredFileName
      ? resumeCandidates.find(candidate => candidate.rowText.includes(desiredFileName))
      : null;
    if (desiredCV.language === 'english' && desiredFileName && !preferredResume && !expanded) {
      const expandedResumes = await this.clickVisibleButtonByText({
        include: ['mostrar', 'curriculums mas', 'curriculos mas', 'currículos más', 'curriculums más', 'resumes more', 'more resumes'],
        exclude: ['siguiente', 'next', 'volver', 'back', 'descartar', 'discard']
      });
      if (expandedResumes) {
        return await this.selectLinkedInResumeOnCurrentStep({ expanded: true });
      }
    }
    const chosenResume = preferredResume || (
      desiredCV.language === 'english'
        ? null
        : resumeCandidates[0]
    );
    if (chosenResume) {
      const { box } = chosenResume;

      const clickX = box.x + box.width - 28;
      const clickY = box.y + box.height / 2;
      await this.page.mouse.click(clickX, clickY).catch(() => null);
      await this.page.waitForTimeout(500);
      return true;
    }

    if (desiredCV.language === 'english' && desiredFileName) {
      return false;
    }

    return await activeModal.evaluate((modal) => {
      const normalize = value => String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const isVisible = el => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          rect.width > 0 &&
          rect.height > 0;
      };
      const textOf = el => normalize([
        el.innerText,
        el.textContent,
        el.getAttribute?.('aria-label'),
        el.getAttribute?.('title'),
        el.closest?.('label')?.innerText,
        el.closest?.('li, div, fieldset')?.innerText
      ].filter(Boolean).join(' '));
      const isResumeText = text => (
        text.includes('curriculum') ||
        text.includes('resume') ||
        text.includes('cv') ||
        text.includes('.pdf')
      );
      const isBlockedText = text => (
        text.includes('mostrar') ||
        text.includes('siguiente') ||
        text.includes('volver') ||
        text.includes('descartar') ||
        text.includes('discard')
      );
      const isDownloadControl = el => {
        const ownText = normalize([
          el.innerText,
          el.textContent,
          el.getAttribute?.('aria-label'),
          el.getAttribute?.('title')
        ].filter(Boolean).join(' '));
        return ownText.includes('descargar') || ownText.includes('download');
      };
      const clickLikeHuman = el => {
        const target =
          el.closest?.('label') ||
          el.closest?.('[role="radio"], [aria-checked]') ||
          el;
        target.click();
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      };

      const checkedResume = Array.from(modal.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [aria-checked="true"]'))
        .some(input => (input.checked || input.getAttribute?.('aria-checked') === 'true') && isResumeText(textOf(input)));
      if (checkedResume) return true;

      const customRadios = Array.from(modal.querySelectorAll('[role="radio"], [aria-checked="false"], [aria-checked]'));
      for (const radio of customRadios) {
        const text = textOf(radio);
        const checked = radio.getAttribute('aria-checked') === 'true';
        if (!isVisible(radio) || checked || isDownloadControl(radio) || !isResumeText(text) || isBlockedText(text)) continue;
        clickLikeHuman(radio);
        return true;
      }

      const formInputs = Array.from(modal.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
      for (const input of formInputs) {
        const text = textOf(input);
        if (input.disabled || input.checked || !isResumeText(text) || isBlockedText(text)) continue;
        clickLikeHuman(input);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }

      const clickableSelectors = [
        'label',
        '[role="radio"]',
        '[aria-checked]',
        '.jobs-document-upload__container',
        '.jobs-resume-picker__resume-btn',
        '.jobs-resume-picker__resume',
        'li'
      ].join(', ');
      const clickables = Array.from(modal.querySelectorAll(clickableSelectors))
        .filter(isVisible)
        .map(el => ({ el, text: textOf(el) }))
        .filter(({ el, text }) => isResumeText(text) && !isBlockedText(text) && !isDownloadControl(el));

      clickables.sort((a, b) => {
        const aScore = Number(a.text.includes('seleccionar') || a.text.includes('select')) + Number(a.text.includes('.pdf'));
        const bScore = Number(b.text.includes('seleccionar') || b.text.includes('select')) + Number(b.text.includes('.pdf'));
        return bScore - aScore;
      });

      if (!clickables.length) return false;
      clickLikeHuman(clickables[0].el);
      return true;
    }).catch(() => false);
  }

  async fillForm(options = {}) {
    const answerEngine = options.answerEngine || new AnswerEngine(this.config);
    const submit = options.submit === true;
    const profile = answerEngine.getProfileSnapshot();

    try {
      this.logger.debug('   Completando formulario LinkedIn...');
      let stepCount = 0;

      while (stepCount < 6) {
        const activeModal = await this.getActiveEasyApplyRoot();
        if (!activeModal) {
          this.logger.debug('   No hay modal Easy Apply activo para completar');
          break;
        }

        const modalText = await activeModal.evaluate(el => (el.innerText || el.textContent || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
        ).catch(() => '');
        if (
          modalText.includes('curriculum') ||
          modalText.includes('resume') ||
          modalText.includes('subir curr') ||
          modalText.includes('elige un archivo') ||
          modalText.includes('elegir archivo')
        ) {
          const selectedExistingResume = await this.selectLinkedInResumeOnCurrentStep();
          if (!selectedExistingResume) {
            await this.uploadCVOnCurrentStep().catch(e => this.logger.debug(`   No se pudo adjuntar CV en este paso: ${this.formatAutomationError(e)}`));
            await this.selectLinkedInResumeOnCurrentStep();
          }
        }

        await this.fillLinkedInRequiredFields(profile);

        const beforeAdvanceSignature = await this.getActiveEasyApplyStepSignature();
        const advanced = await this.clickVisibleButtonByText({
          include: ['next', 'siguiente', 'continue', 'continuar', 'review', 'revisar'],
          exclude: ['submit', 'enviar', 'send application', 'enviar solicitud', 'guardar', 'save', 'descartar', 'discard', 'cancelar', 'cancel', 'cerrar', 'close']
        });

        if (await this.dismissLinkedInNestedConfirmation()) {
          break;
        }

        if (!advanced) break;

        const afterAdvanceSignature = await this.getActiveEasyApplyStepSignature();
        if (beforeAdvanceSignature && beforeAdvanceSignature === afterAdvanceSignature) {
          this.logger.debug('   LinkedIn no avanzo despues del click de progreso');
          break;
        }

        stepCount++;
        this.logger.debug(`   Paso LinkedIn completado: ${stepCount}`);
      }

      if (!submit) {
        this.logger.debug('   Envio final omitido: lo decide la politica de aplicacion');
        return;
      }

      await this.submitLinkedInEasyApply();
    } catch (e) {
      this.logger.warning(`   Error al completar formulario: ${this.formatAutomationError(e)}`);
    }
  }
  
  /**
   * Modo interactivo
   */
  async applyInteractive(maxCount = 10) {
    this.logger.info('ðŸ”” Modo interactivo activado');
    
    if (!this.browser) {
      await this.login();
    }
    
    const jobs = await this.search({
      keywords: this.config.search?.linkedin?.keywords?.slice(0, 3) || [],
      location: '',
      easy_apply_only: true
    });
    
    let applied = 0;
    
    for (const job of jobs.slice(0, maxCount)) {
      console.log(`\nðŸŽ¯ ${job.title} @ ${job.company}`);
      console.log(`   ðŸ“ ${job.location}`);
      console.log(`   ðŸ”— ${job.url}`);
      
      const readline = await import('readline');
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
      });
      
      const answer = await new Promise(resolve => {
        rl.question('   Â¿Aplicar? (s/n/q): ', answer => {
          rl.close();
          resolve(answer.toLowerCase());
        });
      }, profile);
      
      if (answer === 'q') break;
      
      if (answer === 's') {
        this.tracker.addApplication(
          'linkedin',
          job.company,
          job.title,
          job.url,
          'applied_interactive'
        );
        applied++;
      }
    }
    
    return applied;
  }

  /**
   * Cierra el modal de LinkedIn despuÃ©s de aplicar
   */
  async closeLinkedInModal() {
    try {
      // Primero intentar con keyboard (Escape)
      await this.page.keyboard.press('Escape');
      await this.page.waitForTimeout(500);
      
      // Verificar si el modal todavÃ­a estÃ¡ abierto - mÃºltiples selectores
      const modal = await this.page.$('.artdeco-modal-overlay--is-top-layer, .modal__overlay--visible, [data-test-modal-overlay]');
      if (!modal) return;
      
      // Intentar con click forzado usando evaluate - mÃºltiples selectores para el botÃ³n de cerrar
      await this.page.evaluate(() => {
        // Buscar botÃ³n de cerrar - viejos y nuevos selectores
        const selectors = [
          '.artdeco-modal__dismiss',
          'button[aria-label="Dismiss"]',
          'button[aria-label="Cerrar"]',
          'button[aria-label="Close"]',
          '.modal__overlay button',
          'button[data-test-modal-close-btn]'
        ];
        for (const sel of selectors) {
          const btn = document.querySelector(sel);
          if (btn) {
            btn.click();
            return;
          }
        }
        // Si no hay botÃ³n, intentar hacer click fuera del modal
        const overlay = document.querySelector('.artdeco-modal-overlay, .modal__overlay');
        if (overlay) {
          overlay.remove();
        }
      });
      
      await this.page.waitForTimeout(500);
      
      // Si todavÃ­a estÃ¡ abierto, recargar la pÃ¡gina
      const stillOpen = await this.page.$('.artdeco-modal-overlay--is-top-layer, .modal__overlay--visible');
      if (stillOpen) {
        await this.page.reload({ waitUntil: 'domcontentloaded' });
        await this.page.waitForTimeout(3000);
      }
    } catch (e) {
      // Si todo falla, intentar recargar la pÃ¡gina
      try {
        await this.page.reload({ waitUntil: 'domcontentloaded' });
        await this.page.waitForTimeout(3000);
      } catch (e2) {
        // Ignorar
      }
    }
  }
}
