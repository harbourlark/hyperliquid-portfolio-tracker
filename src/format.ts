export function toNumber(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === '') {
    return 0;
  }
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function formatUsd(value: number, decimals = 2): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return value < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatSignedUsd(value: number, decimals = 2): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  if (value > 0) {
    return `+$${formatted}`;
  }
  if (value < 0) {
    return `-$${formatted}`;
  }
  return `$${formatted}`;
}

export function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value === 0) {
    return '-';
  }
  const abs = Math.abs(value);
  const decimals = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatPct(value: number | null, signed = false): string {
  if (value === null || !Number.isFinite(value)) {
    return '-';
  }
  const prefix = signed && value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(2)}%`;
}

export function formatSize(value: number): string {
  const abs = Math.abs(value);
  const decimals = abs >= 100 ? 2 : abs >= 1 ? 4 : 6;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

export interface TableColumn {
  header: string;
  align?: 'left' | 'right';
}

export function renderTable(columns: readonly TableColumn[], rows: readonly (readonly string[])[]): string {
  const widths = columns.map((col, idx) => {
    let max = col.header.length;
    for (const row of rows) {
      const cell = row[idx] ?? '';
      if (cell.length > max) {
        max = cell.length;
      }
    }
    return max;
  });

  const formatRow = (cells: readonly string[]): string =>
    columns
      .map((col, idx) => {
        const text = cells[idx] ?? '';
        const width = widths[idx] ?? text.length;
        return col.align === 'right' ? text.padStart(width) : text.padEnd(width);
      })
      .join('  ');

  const headerLine = formatRow(columns.map((c) => c.header));
  const divider = widths.map((w) => '-'.repeat(w)).join('  ');
  const body = rows.map(formatRow);
  return [headerLine, divider, ...body].join('\n');
}

/** RFC 4180 CSV cell escaping. */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv(headers: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return lines.join('\n') + '\n';
}
