const useColor = process.stdout.isTTY && !process.env.NO_COLOR;

const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);

const LEVELS = {
  info: paint('36', '[info]'),
  ok: paint('32', '[ ok ]'),
  warn: paint('33', '[warn]'),
  error: paint('31', '[err ]'),
  debug: paint('2', '[dbg ]'),
};

function stamp() {
  return new Date().toISOString().slice(11, 19);
}

export function createLogger(scope = 'orbs') {
  const emit = (level, msg) => {
    const line = `${paint('2', stamp())} ${LEVELS[level]} ${paint('2', scope)} ${msg}`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };

  return {
    info: (msg) => emit('info', msg),
    ok: (msg) => emit('ok', msg),
    warn: (msg) => emit('warn', msg),
    error: (msg) => emit('error', msg),
    debug: (msg) => {
      if (process.env.DEBUG || process.env.VERBOSE) emit('debug', msg);
    },
  };
}

export function maskToken(token) {
  if (!token) return '(vazio)';
  if (token.length <= 12) return `${token.slice(0, 3)}…`;
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}
