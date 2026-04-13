/**
 * Computrabajo Bot - Scraping de ofertas en Computrabajo
 */

import axios from 'axios';
import * as cheerio from 'cheerio';

export class ComputrabajoBot {
  constructor(config, cvManager, tracker, logger) {
    this.config = config;
    this.cvManager = cvManager;
    this.tracker = tracker;
    this.logger = logger;
    this.platform = 'computrabajo';
    
    this.baseURLs = {
      ar: 'https://ar.computrabajo.com',
      mx: 'https://mx.computrabajo.com',
      co: 'https://co.computrabajo.com',
      cl: 'https://cl.computrabajo.com',
      pe: 'https://pe.computrabajo.com',
      ec: 'https://ec.computrabajo.com',
      uy: 'https://uy.computrabajo.com'
    };
  }
  
  getBaseURL(country = 'ar') {
    return this.baseURLs[country] || this.baseURLs.ar;
  }
  
  /**
   * Busca ofertas de trabajo
   */
  async search(searchConfig) {
    const jobs = [];
    const keywords = searchConfig.keywords || [];
    const country = searchConfig.country || 'ar';
    const baseURL = this.getBaseURL(country);
    
    for (const keyword of keywords) {
      try {
        const url = `${baseURL}/trabajo-de-${keyword.toLowerCase().replace(/ /g, '-')}`;
        
        const response = await axios.get(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          },
          timeout: 15000
        });
        
        const $ = cheerio.load(response.data);
        
        // Buscar ofertas - el selector varía por país
        const jobCards = $('.box-ofertas, .job-box, .offer-item');
        
        jobCards.each((i, el) => {
          try {
            const titleEl = $(el).find('.titulo-oferta a, .title a, h3 a').first();
            const companyEl = $(el).find('.empresa-oferta, .company, .company-name').first();
            const locationEl = $(el).find('.lugar-oferta, .location, .location-text').first();
            const linkEl = $(el).find('a').first();
            
            if (titleEl.length) {
              const title = titleEl.text().trim();
              const link = titleEl.attr('href') || '';
              
              if (title) {
                jobs.push({
                  platform: 'computrabajo',
                  title,
                  company: companyEl.text().trim() || 'N/A',
                  location: locationEl.text().trim() || 'N/A',
                  url: link.startsWith('http') ? link : baseURL + link,
                  country
                });
              }
            }
          } catch (e) {
            // Skip individual errors
          }
        });
        
      } catch (e) {
        this.logger.error(`Error buscando ${keyword}: ${e.message}`);
      }
    }
    
    this.logger.info(`🔍 Computrabajo (${country.toUpperCase()}): ${jobs.length} ofertas encontradas`);
    return jobs;
  }
  
/**
    * Aplica a una oferta (requiere login - en desarrollo)
    */
  async apply(maxCount = 10) {
    this.logger.warning('⚠️ Computrabajo: Aplicación automática en desarrollo');
    this.logger.info('   Por ahora solo hace scraping de ofertas');
    return 0;
  }
  
  /**
   * Cierra el navegador (no aplica para este bot)
   */
  async close(keepOpen = false) {
    // No hay navegador para cerrar
  }
}