/**
 * Tracker - Registro de postulaciones
 */

import fs from 'fs';
import path from 'path';

export class Tracker {
  constructor() {
    this.dataDir = path.join(process.cwd(), 'data');
    this.csvPath = path.join(this.dataDir, 'applications.csv');
    
    // Crear directorio si no existe
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    
    this.initCSV();
  }
  
  /**
   * Inicializa el archivo CSV si no existe
   */
  initCSV() {
    if (!fs.existsSync(this.csvPath)) {
      const headers = 'date,platform,company,job_title,job_url,status,cv_used,notes,error_message\n';
      fs.writeFileSync(this.csvPath, headers, 'utf8');
    }
  }
  
  /**
   * Registra una nueva postulación
   */
  addApplication(platform, company, jobTitle, jobUrl, status = 'pending', cvUsed = '', notes = '', error = '') {
    const row = [
      new Date().toISOString().replace('T', ' ').split('.')[0],
      this.escapeCSV(this.cleanCSVText(platform)),
      this.escapeCSV(this.cleanCSVText(company)),
      this.escapeCSV(this.cleanCSVText(jobTitle)),
      this.escapeCSV(this.cleanCSVText(jobUrl)),
      this.escapeCSV(this.cleanCSVText(status)),
      this.escapeCSV(this.cleanCSVText(cvUsed)),
      this.escapeCSV(this.cleanCSVText(notes)),
      this.escapeCSV(this.cleanCSVText(error))
    ].join(',');
    
    fs.appendFileSync(this.csvPath, row + '\n', 'utf8');
  }
  
  /**
   * Escapa valores para CSV
   */
  escapeCSV(value) {
    if (!value) return '';
    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  cleanCSVText(value) {
    if (!value) return '';
    return String(value).replace(/\s+/g, ' ').trim();
  }
  
  /**
   * Retorna estadísticas de postulaciones
   */
  getStats() {
    const stats = {
      total: 0,
      success: 0,
      failed: 0,
      pending: 0,
      byPlatform: {}
    };
    
    if (!fs.existsSync(this.csvPath)) {
      return stats;
    }
    
    const rows = this.parseCSVContent(fs.readFileSync(this.csvPath, 'utf8'));

    // Skip header
    for (let i = 1; i < rows.length; i++) {
      const columns = rows[i];
      if (columns.length < 5) continue;
      
      stats.total++;
      
      const platform = (columns[1] || '').toLowerCase();
      const status = (columns[5] || '').toLowerCase();
      const notes = (columns[7] || '').toLowerCase();
      const isConfirmedLinkedInApply = platform === 'linkedin' &&
        status === 'applied' &&
        notes.includes('confirmed by linkedin:');
      const isNonLinkedInApply = platform !== 'linkedin' && ['applied', 'success'].includes(status);

      if (isConfirmedLinkedInApply || isNonLinkedInApply) {
        stats.success++;
      } else if (status === 'failed' || status === 'error') {
        stats.failed++;
      } else {
        stats.pending++;
      }
      
      stats.byPlatform[columns[1]] = (stats.byPlatform[columns[1]] || 0) + 1;
    }
    
    return stats;
  }
  
  /**
   * Parsea una línea CSV (maneja comillas)
   */
  parseCSVLine(line) {
    const result = [];
    let current = '';
    let inQuotes = false;
    
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current);
        current = '';
      } else {
        current += char;
      }
    }
    
    result.push(current);
    return result;
  }

  parseCSVContent(content) {
    const rows = [];
    let current = '';
    let row = [];
    let inQuotes = false;

    for (let i = 0; i < content.length; i++) {
      const char = content[i];

      if (char === '"') {
        if (inQuotes && content[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        row.push(current);
        current = '';
      } else if ((char === '\n' || char === '\r') && !inQuotes) {
        if (char === '\r' && content[i + 1] === '\n') {
          i++;
        }
        row.push(current);
        if (row.some(value => String(value).trim())) {
          rows.push(row);
        }
        row = [];
        current = '';
      } else {
        current += char;
      }
    }

    if (current || row.length) {
      row.push(current);
      if (row.some(value => String(value).trim())) {
        rows.push(row);
      }
    }

    return rows;
  }
  
  /**
   * Obtiene las últimas postulaciones
   */
  getRecent(limit = 10, platform = null) {
    const results = [];
    
    if (!fs.existsSync(this.csvPath)) {
      return results;
    }
    
    const rows = this.parseCSVContent(fs.readFileSync(this.csvPath, 'utf8')).slice(1);
    
    // Filter by platform if specified
    const filtered = platform 
      ? rows.filter(row => row[1] === platform)
      : rows;
    
    // Last N
    return filtered.slice(-limit);
  }
}
