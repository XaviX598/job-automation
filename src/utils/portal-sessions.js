import fs from 'fs';
import path from 'path';

export const PORTAL_DEFINITIONS = [
  {
    id: 'linkedin',
    name: 'LinkedIn',
    description: 'Easy Apply con sesión persistente por usuario.',
    loginUrl: 'https://www.linkedin.com/login',
    sessionCheckUrl: 'https://www.linkedin.com/',
    automationUsesPortalSession: true,
    loggedOutPatterns: ['iniciar sesión', 'iniciar sesion', 'sign in', 'join now']
  },
  {
    id: 'indeed',
    name: 'Indeed',
    description: 'Portal con sesión persistente para postulaciones Indeed.',
    loginUrl: 'https://secure.indeed.com/account/login',
    sessionCheckUrl: 'https://secure.indeed.com/account',
    automationUsesPortalSession: true,
    loggedOutPatterns: ['sign in', 'iniciar sesión', 'iniciar sesion', 'create an account']
  },
  {
    id: 'computrabajo',
    name: 'Computrabajo',
    description: 'Cuenta guardada para futuras automatizaciones del portal.',
    loginUrl: 'https://www.computrabajo.com.ec/login',
    sessionCheckUrl: 'https://www.computrabajo.com.ec/candidatos',
    automationUsesPortalSession: false,
    loggedOutPatterns: ['iniciar sesión', 'iniciar sesion', 'login', 'acceso candidatos']
  },
  {
    id: 'multitrabajo',
    name: 'Multitrabajo',
    description: 'Cuenta guardada para futuras automatizaciones del portal.',
    loginUrl: 'https://www.multitrabajos.com/login',
    sessionCheckUrl: 'https://www.multitrabajos.com/postulantes',
    automationUsesPortalSession: false,
    loggedOutPatterns: ['iniciar sesión', 'iniciar sesion', 'login', 'ingresar']
  }
];

export function normalizeUserId(userId = 'default') {
  const normalized = String(userId || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 80);
  return normalized || 'default';
}

export function getPortalDefinition(portalId) {
  return PORTAL_DEFINITIONS.find(portal => portal.id === portalId);
}

export function getUserDataDir(projectRoot, userId = 'default') {
  return path.join(projectRoot, 'data', 'users', normalizeUserId(userId));
}

export function getPortalProfileDir(projectRoot, portalId, userId = 'default') {
  return path.join(getUserDataDir(projectRoot, userId), 'browser-profiles', portalId);
}

function getPortalSessionsPath(projectRoot, userId = 'default') {
  return path.join(getUserDataDir(projectRoot, userId), 'portal-sessions.json');
}

export function readPortalSessions(projectRoot, userId = 'default') {
  const sessionsPath = getPortalSessionsPath(projectRoot, userId);
  if (!fs.existsSync(sessionsPath)) return {};

  try {
    return JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
  } catch {
    return {};
  }
}

export function writePortalSession(projectRoot, userId, portalId, patch) {
  const normalizedUserId = normalizeUserId(userId);
  const sessionsPath = getPortalSessionsPath(projectRoot, normalizedUserId);
  fs.mkdirSync(path.dirname(sessionsPath), { recursive: true });

  const sessions = readPortalSessions(projectRoot, normalizedUserId);
  sessions[portalId] = {
    ...(sessions[portalId] || {}),
    ...patch,
    updatedAt: new Date().toISOString()
  };

  fs.writeFileSync(sessionsPath, JSON.stringify(sessions, null, 2), 'utf8');
  return sessions[portalId];
}

export function getPortals(projectRoot, userId = 'default') {
  const normalizedUserId = normalizeUserId(userId);
  const sessions = readPortalSessions(projectRoot, normalizedUserId);

  return PORTAL_DEFINITIONS.map(portal => {
    const session = sessions[portal.id] || {};
    const connected = session.connected === true;
    const sessionPath = getPortalProfileDir(projectRoot, portal.id, normalizedUserId);

    return {
      ...portal,
      userId: normalizedUserId,
      connected,
      status: connected ? 'connected' : 'disconnected',
      verifiedAt: session.verifiedAt || null,
      lastCheckedAt: session.lastCheckedAt || null,
      lastUrl: session.lastUrl || '',
      lastError: session.lastError || '',
      sessionPath: path.relative(projectRoot, sessionPath).replace(/\\/g, '/')
    };
  });
}
