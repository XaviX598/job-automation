/**
 * Multitrabajo Bot - Scraping de ofertas en Multitrabajo
 */

import axios from 'axios';
import * as cheerio from 'cheerio';

export class MultitrabajoBot {
  constructor(config, cvManager, tracker, logger) {
    this.config = config;
    this.cvManager = cvManager;
    this.tracker = tracker;
    this.logger = logger;
    this.platform = 'multitrabajo';
    
    this.baseURLs = {
      ec: 'https://www.multitrabajos.com',
      co: 'https://www.multitrabajos.com.co',
      pe: 'https://www.multitrabajos.com.pe'
    };
  }
  
  getBaseURL(country = 'ec') {
    return this.baseURLs[country] || this.baseURLs.ec;
  }
  
  /**
   * Busca ofertas de trabajo
   */
  async search(searchConfig) {
    const jobs = [];
    const keywords = searchConfig.keywords || [];
    const country = searchConfig.country || 'ec';
    const baseURL = this.getBaseURL(country);
    
    // Multitrabajo puede tener estructura variable según el país
    this.logger.warning('⚠️ Multitrabajo: Estructura variable, intentando...');
    
    for (const keyword of keywords) {
      try {
        // Intentar diferentes formatos de URL
        const urls = [
          `${baseURL}/empleos/${keyword.toLowerCase().replace(/ /g, '-')}`,
          `${baseURL}/search?q=${encodeURIComponent(keyword)}`,
          `${baseURL}/?q=${encodeURIComponent(keyword)}`
        ];
        
        for (const url of urls) {
          try {
            const response = await axios.get(url, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
              },
              timeout: 10000
            });
            
            const $ = cheerio.load(response.data);
            
            // Buscar ofertas - selectores genéricos
            const jobCards = $('article, .job, .offer, .item-trabajo, .result-item');
            
            if (jobCards.length > 0) {
              jobCards.each((i, el) => {
                try {
                  const titleEl = $(el).find('h2 a, h3 a, .title a, a.title').first();
                  const companyEl = $(el).find('.company, .company-name, .empresa').first();
                  const locationEl = $(el).find('.location, .lugar, .ubicacion').first();
                  const linkEl = $(el).find('a').first();
                  
                  if (titleEl.length) {
                    const title = titleEl.text().trim();
                    const link = titleEl.attr('href') || '';
                    
                    if (title && title.length > 3) {
                      jobs.push({
                        platform: 'multitrabajo',
                        title,
                        company: companyEl.text().trim() || 'N/A',
                        location: locationEl.text().trim() || 'N/A',
                        url: link.startsWith('http') ? link : baseURL + link,
                        country
                      });
                    }
                  }
                } catch (e) {
                  // Skip
                }
              });
              
              // Si encontramos ofertas, salir del loop
              if (jobs.length > 0) break;
            }
            
          } catch (e) {
            // Try next URL
          }
        }
        
      } catch (e) {
        this.logger.error(`Error buscando ${keyword}: ${e.message}`);
      }
    }
    
    this.logger.info(`🔍 Multitrabajo (${country.toUpperCase()}): ${jobs.length} ofertas encontradas`);
    return jobs;
  }
  
  /**
   * Aplica automáticamente (en desarrollo)
   */
  async apply(maxCount = 10) {
    this.logger.warning('⚠️ Multitrabajo: Aplicación automática en desarrollo');
    return 0;
  }

  async close(keepOpen = false) {
    // No hay navegador para cerrar todavia.
  }
}
