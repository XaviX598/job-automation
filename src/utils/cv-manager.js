/**
 * CV Manager - Detecta idioma y selecciona el CV correcto
 */

import fs from 'fs';
import path from 'path';

export class CVManager {
  constructor(cvConfig) {
    this.cvSpanish = cvConfig.spanish || '';
    this.cvEnglish = cvConfig.english || '';
    
    // Validar que existan
    this.exists = {
      spanish: fs.existsSync(this.cvSpanish),
      english: fs.existsSync(this.cvEnglish)
    };
  }
  
  // Palabras clave para detección de idioma
  static ENGLISH_KEYWORDS = [
    'required', 'experience', 'skills', 'qualifications', 'responsibilities',
    'benefits', 'apply now', 'job description', 'bachelor', 'master',
    'years of experience', 'professional', 'team player', 'communication',
    'problem solving', 'lead', 'senior', 'junior', 'developer', 'engineer',
    'position', 'opportunity', 'join our team', 'we are looking for'
  ];
  
  static SPANISH_KEYWORDS = [
    'requisitos', 'experiencia', 'habilidades', 'calificaciones', 'responsabilidades',
    'beneficios', 'postularse', 'descripción', 'licenciatura', 'profesional',
    'años de experiencia', 'trabajo en equipo', 'comunicación', 'resolución de problemas',
    'senior', 'junior', 'desarrollador', 'puesto', 'buscamos', 'te buscamos',
    'únete a nuestro equipo', 'sueldo', 'contrato', 'modalidad'
  ];
  
  /**
   * Detecta si la oferta está en inglés o español
   */
  detectLanguage(jobDescription) {
    const text = (jobDescription || '').toLowerCase();
    
    let englishScore = 0;
    let spanishScore = 0;
    
    for (const kw of CVManager.ENGLISH_KEYWORDS) {
      if (text.includes(kw.toLowerCase())) englishScore++;
    }
    
    for (const kw of CVManager.SPANISH_KEYWORDS) {
      if (text.includes(kw.toLowerCase())) spanishScore++;
    }
    
    return englishScore > spanishScore ? 'english' : 'spanish';
  }
  
  /**
   * Retorna la ruta al CV apropiado según el idioma de la oferta
   */
  getCV(jobDescription = '') {
    const language = jobDescription ? this.detectLanguage(jobDescription) : 'spanish';
    
    if (language === 'english') {
      return {
        path: this.cvEnglish,
        language: 'english',
        exists: this.exists.english
      };
    }
    
    return {
      path: this.cvSpanish,
      language: 'spanish',
      exists: this.exists.spanish
    };
  }
  
  /**
   * Retorna el CV para un idioma específico
   */
  getCVByLanguage(language) {
    if (language === 'english') {
      return {
        path: this.cvEnglish,
        exists: this.exists.english
      };
    }
    return {
      path: this.cvSpanish,
      exists: this.exists.spanish
    };
  }
  
  /**
   * Valida que los CVs existan
   */
  validate() {
    return {
      spanish: {
        exists: this.exists.spanish,
        path: this.cvSpanish
      },
      english: {
        exists: this.exists.english,
        path: this.cvEnglish
      }
    };
  }
}