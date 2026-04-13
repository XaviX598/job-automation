export const APPLICATION_MODES = {
  AUTOMATIC: 'automatic',
  SEMI: 'semi'
};

const MODE_ALIASES = {
  auto: APPLICATION_MODES.AUTOMATIC,
  automatico: APPLICATION_MODES.AUTOMATIC,
  automatica: APPLICATION_MODES.AUTOMATIC,
  automatic: APPLICATION_MODES.AUTOMATIC,
  semi: APPLICATION_MODES.SEMI,
  semiautomatic: APPLICATION_MODES.SEMI,
  semi_automatic: APPLICATION_MODES.SEMI,
  'semi-automatic': APPLICATION_MODES.SEMI,
  asistido: APPLICATION_MODES.SEMI,
  assisted: APPLICATION_MODES.SEMI,
  interactive: APPLICATION_MODES.SEMI
};

export function normalizeApplicationMode(mode, fallback = APPLICATION_MODES.SEMI) {
  if (!mode) return fallback;

  const normalized = String(mode).trim().toLowerCase();
  return MODE_ALIASES[normalized] || fallback;
}

export function isAutomaticMode(mode) {
  return normalizeApplicationMode(mode) === APPLICATION_MODES.AUTOMATIC;
}

