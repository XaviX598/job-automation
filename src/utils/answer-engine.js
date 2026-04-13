/**
 * Local answer engine.
 *
 * This is intentionally deterministic for now: it answers from the user's
 * configured profile instead of inventing data. Later we can plug an LLM here,
 * but the contract should remain the same: never fabricate missing facts.
 */
export class AnswerEngine {
  constructor(config = {}) {
    this.config = config;
    this.profile = config.profile || {};
    this.screeningAnswers = config.screening_answers || {};
    this.screeningProfile = config.screening_profile || {};
    this.defaultAnswers = config.default_answers || {};
  }

  getProfileSnapshot() {
    const skills = Array.isArray(this.profile.skills)
      ? this.profile.skills.join(', ')
      : String(this.profile.skills || this.screeningAnswers.primary_skills || '');

    const education = Array.isArray(this.profile.education)
      ? this.profile.education.join(', ')
      : String(this.profile.education || this.screeningAnswers.education || '');

    const languages = this.profile.languages && typeof this.profile.languages === 'object'
      ? Object.entries(this.profile.languages).map(([name, level]) => `${name}: ${level}`).join(', ')
      : String(this.screeningAnswers.languages || '');

    return {
      name: this.profile.name || '',
      email: this.profile.email || '',
      phone: this.profile.phone || '',
      location: this.profile.location || '',
      linkedinUrl: this.profile.linkedin_url || '',
      skills,
      education,
      languages,
      experienceYears: this.screeningProfile.experience?.default_years || this.profile.experience_years || this.screeningAnswers.years_of_experience || '',
      experienceRole: this.profile.experience_role || '',
      availability: this.profile.availability || this.screeningAnswers.availability || '',
      expectedSalary: this.screeningProfile.compensation?.expected_monthly_usd || this.profile.expected_salary || this.screeningAnswers.expected_salary || '',
      minimumSalary: this.screeningProfile.compensation?.minimum_monthly_usd || this.screeningAnswers.minimum_salary || this.profile.expected_salary || '',
      negotiableSalary: this.screeningProfile.compensation?.negotiable_answer || this.screeningProfile.compensation?.expected_monthly_usd || this.profile.expected_salary || '',
      currency: this.profile.currency || 'USD',
      coverLetterEn: this.defaultAnswers.cover_letter || '',
      coverLetterEs: this.defaultAnswers.cover_letter_es || '',
      rawScreeningAnswers: this.screeningAnswers,
      screeningProfile: this.screeningProfile
    };
  }

  answerQuestion(question = '', context = {}) {
    const q = String(question).toLowerCase();
    const profile = this.getProfileSnapshot();
    const lang = context.language || this.detectQuestionLanguage(q);

    if (q.includes('name') || q.includes('nombre')) return profile.name;
    if (q.includes('email') || q.includes('correo')) return profile.email;
    if (q.includes('phone') || q.includes('telefono') || q.includes('teléfono')) return profile.phone;
    if (q.includes('location') || q.includes('ubicacion') || q.includes('ubicación') || q.includes('city') || q.includes('ciudad')) return profile.location;
    if (q.includes('salary') || q.includes('sueldo') || q.includes('salario') || q.includes('expectativa')) {
      return q.includes('negotiable') || q.includes('negociable') ? profile.negotiableSalary : profile.expectedSalary;
    }
    if (q.includes('experience') || q.includes('experiencia') || q.includes('years') || q.includes('años')) return profile.experienceYears;
    if (q.includes('skill') || q.includes('tecnolog') || q.includes('habilidad')) return profile.skills;
    if (q.includes('education') || q.includes('degree') || q.includes('educacion') || q.includes('educación') || q.includes('titulo') || q.includes('título')) return profile.education;
    if (q.includes('available') || q.includes('availability') || q.includes('disponibilidad') || q.includes('start date')) return profile.availability;
    if (q.includes('full time') || q.includes('full-time') || q.includes('tiempo completo')) return this.screeningProfile.availability?.full_time || 'Sí';
    if (q.includes('schedule') || q.includes('horario')) return this.screeningProfile.availability?.adapt_to_any_schedule || profile.availability;
    if (q.includes('language') || q.includes('idioma')) return profile.languages;
    if (q.includes('linkedin')) return profile.linkedinUrl;
    if (q.includes('visa')) {
      if (q.includes('have') || q.includes('has') || q.includes('tienes') || q.includes('posees') || q.includes('cuentas con')) {
        return this.screeningProfile.authorization?.has_visa || 'No';
      }
      return this.screeningProfile.authorization?.can_relocate_if_company_supports_visa || '';
    }

    if (q.includes('sponsor') || q.includes('patrocinio')) {
      return this.screeningAnswers.will_you_require_sponsorship || this.screeningAnswers.requieres_patrocinio || '';
    }

    if (q.includes('eligible') || q.includes('autorizacion') || q.includes('autorización')) {
      return this.screeningAnswers.are_you_legally_eligible_to_work || this.screeningAnswers.tienes_autorizacion_trabajar || '';
    }

    if (q.includes('cover') || q.includes('carta') || q.includes('presentacion') || q.includes('presentación')) {
      return lang === 'spanish' ? profile.coverLetterEs : profile.coverLetterEn;
    }

    return '';
  }

  detectQuestionLanguage(text = '') {
    const t = String(text).toLowerCase();
    const spanishSignals = ['años', 'experiencia', 'disponibilidad', 'sueldo', 'salario', 'correo', 'teléfono', 'ubicación'];
    return spanishSignals.some(signal => t.includes(signal)) ? 'spanish' : 'english';
  }
}
