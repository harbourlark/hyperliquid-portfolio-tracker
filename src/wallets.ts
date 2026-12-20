import { readFileSync } from 'node:fs';

export interface TrackedWallet {
  address: string;
  label: string;
}

const ETH_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export function validateAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!ETH_ADDRESS_RE.test(trimmed)) {
    throw new Error(
      `Invalid Hyperliquid wallet address "${raw}". Expected a 42-character 0x hex address.`,
    );
  }
  return trimmed.toLowerCase();
}

export function shortAddress(address: string): string {
  if (address.length < 12) {
    return address;
  }
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function parseWalletsFileContent(content: string, sourcePath: string): TrackedWallet[] {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error(`Wallets file "${sourcePath}" is empty.`);
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(
        `Failed to parse JSON wallets file "${sourcePath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const items: unknown[] = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { wallets?: unknown }).wallets)
        ? ((parsed as { wallets: unknown[] }).wallets)
        : [];

    if (items.length === 0) {
      throw new Error(`JSON wallets file "${sourcePath}" must contain a non-empty array of addresses or { address, label } objects.`);
    }

    return items.map((entry, idx) => {
      if (typeof entry === 'string') {
        const address = validateAddress(entry);
        return { address, label: shortAddress(address) };
      }
      if (typeof entry === 'object' && entry !== null && typeof (entry as { address?: unknown }).address === 'string') {
        const obj = entry as { address: string; label?: unknown };
        const address = validateAddress(obj.address);
        const label = typeof obj.label === 'string' && obj.label.trim().length > 0
          ? obj.label.trim()
          : shortAddress(address);
        return { address, label };
      }
      throw new Error(`Invalid wallet entry at index ${idx} in "${sourcePath}".`);
    });
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (lines.length === 0) {
    throw new Error(`No wallet addresses found in "${sourcePath}".`);
  }

  return lines.map((line) => {
    const parts = line.split(/[\s,]+/).filter(Boolean);
    const first = parts[0] ?? '';
    const address = validateAddress(first);
    const label = parts.length > 1 ? parts.slice(1).join(' ') : shortAddress(address);
    return { address, label };
  });
}

export function resolveWallets(options: {
  addressFlags: readonly string[];
  walletsFile?: string;
  envAddress?: string;
  envWallets?: string;
}): TrackedWallet[] {
  const collected: TrackedWallet[] = [];

  for (const rawFlag of options.addressFlags) {
    const parts = rawFlag
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      throw new Error('Flag --address cannot be empty.');
    }
    for (const part of parts) {
      const address = validateAddress(part);
      collected.push({ address, label: shortAddress(address) });
    }
  }

  if (options.walletsFile) {
    const content = readFileSync(options.walletsFile, 'utf8');
    collected.push(...parseWalletsFileContent(content, options.walletsFile));
  }

  if (collected.length === 0) {
    const envCombined = [options.envAddress, options.envWallets]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join(',');
    if (envCombined.length > 0) {
      for (const part of envCombined.split(',').map((s) => s.trim()).filter(Boolean)) {
        const address = validateAddress(part);
        collected.push({ address, label: shortAddress(address) });
      }
    }
  }

  if (collected.length === 0) {
    throw new Error(
      'At least one wallet address is required. Pass --address 0x... (repeatable) or --wallets <file>.',
    );
  }

  const deduped = new Map<string, TrackedWallet>();
  for (const wallet of collected) {
    if (!deduped.has(wallet.address)) {
      deduped.set(wallet.address, wallet);
    }
  }

  return Array.from(deduped.values());
}
