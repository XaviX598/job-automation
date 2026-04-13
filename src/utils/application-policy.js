import { APPLICATION_MODES, normalizeApplicationMode } from './application-mode.js';

const DEFAULT_BLOCKING_TEXT = [
  'captcha',
  'checkpoint',
  'security check',
  'verify you are human',
  'prove you are human',
  'unusual activity',
  'verificacion',
  'verificación',
  'comprueba que eres humano',
  'demuestra que eres humano',
  'actividad inusual'
];

export class ApplicationPolicy {
  constructor(config = {}, logger = console) {
    this.config = config;
    this.logger = logger;
    this.applicationConfig = config.application || {};
    this.guardrails = this.applicationConfig.guardrails || {};
  }

  getMode(explicitMode) {
    return normalizeApplicationMode(
      explicitMode || this.applicationConfig.mode,
      APPLICATION_MODES.SEMI
    );
  }

  shouldAutoSubmit(mode) {
    return this.getMode(mode) === APPLICATION_MODES.AUTOMATIC;
  }

  async evaluateBeforeSubmit({ page, platform, mode, jobInfo = {} }) {
    const resolvedMode = this.getMode(mode);

    if (resolvedMode !== APPLICATION_MODES.AUTOMATIC) {
      return {
        allow: false,
        mode: resolvedMode,
        reason: 'semi-automatic mode requires user confirmation'
      };
    }

    if (page) {
      const blocker = await this.detectVerificationBlocker(page);
      if (blocker.found) {
        return {
          allow: false,
          mode: resolvedMode,
          reason: `verification blocker detected: ${blocker.keyword}`
        };
      }

      if (this.guardrails.block_required_empty_fields !== false) {
        const emptyRequired = await this.countEmptyRequiredFields(page);
        if (emptyRequired > 0) {
          return {
            allow: false,
            mode: resolvedMode,
            reason: `${emptyRequired} required field(s) still empty`
          };
        }

        const invalidRequired = await this.countInvalidRequiredFields(page);
        if (invalidRequired > 0) {
          return {
            allow: false,
            mode: resolvedMode,
            reason: `${invalidRequired} required field(s) still invalid`
          };
        }
      }
    }

    if (this.guardrails.allowed_platforms?.length) {
      const allowed = this.guardrails.allowed_platforms.includes(platform);
      if (!allowed) {
        return {
          allow: false,
          mode: resolvedMode,
          reason: `${platform} is not enabled for automatic submit`
        };
      }
    }

    return {
      allow: true,
      mode: resolvedMode,
      reason: 'automatic submit allowed',
      jobInfo
    };
  }

  async detectVerificationBlocker(page) {
    const url = page.url().toLowerCase();
    const keywords = this.guardrails.blocking_text || DEFAULT_BLOCKING_TEXT;

    for (const keyword of keywords) {
      if (url.includes(String(keyword).toLowerCase())) {
        return { found: true, keyword };
      }
    }

    const bodyText = await page.evaluate(() => document.body?.innerText?.toLowerCase().slice(0, 10000) || '');
    for (const keyword of keywords) {
      if (bodyText.includes(String(keyword).toLowerCase())) {
        return { found: true, keyword };
      }
    }

    return { found: false };
  }

  async countEmptyRequiredFields(page) {
    return page.evaluate(() => {
      const fields = Array.from(document.querySelectorAll('input, textarea, select'));

      return fields.filter(field => {
        const style = window.getComputedStyle(field);
        const rect = field.getBoundingClientRect();
        const visible = style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          rect.width > 0 &&
          rect.height > 0;

        if (!visible || field.disabled || field.readOnly) return false;

        const required = field.required || field.getAttribute('aria-required') === 'true';
        if (!required) return false;

        if (field.type === 'checkbox' || field.type === 'radio') return !field.checked;
        return !String(field.value || '').trim();
      }).length;
    });
  }

  async countInvalidRequiredFields(page) {
    return page.evaluate(() => {
      const fields = Array.from(document.querySelectorAll('input, textarea, select'));

      return fields.filter(field => {
        const style = window.getComputedStyle(field);
        const rect = field.getBoundingClientRect();
        const visible = style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          rect.width > 0 &&
          rect.height > 0;

        if (!visible || field.disabled || field.readOnly) return false;

        const required = field.required || field.getAttribute('aria-required') === 'true';
        if (!required) return false;
        if (!String(field.value || '').trim()) return false;

        return field.getAttribute('aria-invalid') === 'true' ||
          (typeof field.checkValidity === 'function' && !field.checkValidity());
      }).length;
    });
  }
}
