export interface ParsedArgs {
  command: string | null;
  flags: Map<string, string[]>;
  positionals: string[];
}

const VALUE_FLAGS = new Set([
  'address',
  'addresses',
  'wallets',
  'days',
  'coin',
  'format',
  'out',
  'dex',
  'duration',
  'preview',
  'warn-margin-pct',
  'warn-liq-pct',
  'side',
  'status',
  'limit',
  'min-change-usd',
  'moves',
]);

const BOOLEAN_FLAGS = new Set([
  'testnet',
  'json',
  'live',
  'help',
  'version',
  'no-ledger',
  'history',
  'current',
  'include-unchanged',
]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  let command: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }

    if (token === '-h' || token === '--help') {
      pushFlag(flags, 'help', 'true');
      continue;
    }

    if (token === '-v' || token === '--version') {
      pushFlag(flags, 'version', 'true');
      continue;
    }

    if (token.startsWith('--')) {
      const stripped = token.slice(2);
      const eqIdx = stripped.indexOf('=');
      if (eqIdx !== -1) {
        const key = stripped.slice(0, eqIdx);
        const val = stripped.slice(eqIdx + 1);
        if (!VALUE_FLAGS.has(key) && !BOOLEAN_FLAGS.has(key)) {
          throw new Error(`Unknown flag: --${key}`);
        }
        pushFlag(flags, key, val);
        continue;
      }

      if (BOOLEAN_FLAGS.has(stripped)) {
        pushFlag(flags, stripped, 'true');
        continue;
      }

      if (VALUE_FLAGS.has(stripped)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`Flag --${stripped} requires a value.`);
        }
        pushFlag(flags, stripped, next);
        i += 1;
        continue;
      }

      throw new Error(`Unknown flag: --${stripped}`);
    }

    if (command === null) {
      command = token;
    } else {
      positionals.push(token);
    }
  }

  return { command, flags, positionals };
}

function pushFlag(flags: Map<string, string[]>, key: string, value: string): void {
  const existing = flags.get(key);
  if (existing) {
    existing.push(value);
  } else {
    flags.set(key, [value]);
  }
}

export function readBoolFlag(flags: Map<string, string[]>, name: string, fallback = false): boolean {
  const values = flags.get(name);
  if (!values || values.length === 0) {
    return fallback;
  }
  const last = values[values.length - 1]?.toLowerCase();
  if (last === 'true' || last === '1' || last === 'yes') {
    return true;
  }
  if (last === 'false' || last === '0' || last === 'no') {
    return false;
  }
  throw new Error(`Invalid boolean value for --${name}: "${values[values.length - 1]}"`);
}

export function readStringFlag(flags: Map<string, string[]>, name: string): string | undefined {
  const values = flags.get(name);
  if (!values || values.length === 0) {
    return undefined;
  }
  return values[values.length - 1];
}

export function readStringFlags(flags: Map<string, string[]>, name: string): string[] {
  return flags.get(name) ?? [];
}

/** Combine repeatable --address and --addresses flags into a single list. */
export function readAddressFlags(flags: Map<string, string[]>): string[] {
  return [...readStringFlags(flags, 'address'), ...readStringFlags(flags, 'addresses')];
}

export function readIntegerFlag(
  flags: Map<string, string[]>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readStringFlag(flags, name);
  if (raw === undefined) {
    return fallback;
  }
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Flag --${name} must be an integer between ${min} and ${max} (got "${raw}").`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Flag --${name} must be between ${min} and ${max} (got ${raw}).`);
  }
  return parsed;
}

export function readNumberFlag(
  flags: Map<string, string[]>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readStringFlag(flags, name);
  if (raw === undefined) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Flag --${name} must be a number between ${min} and ${max} (got "${raw}").`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Flag --${name} must be between ${min} and ${max} (got ${raw}).`);
  }
  return parsed;
}
