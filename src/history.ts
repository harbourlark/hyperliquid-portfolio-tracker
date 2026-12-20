import type {
  RestClient,
  UserFill,
  UserFunding,
  UserNonFundingLedgerUpdate,
} from '@siebly/hyperliquid-api';

const PAGE_LIMIT = 2000;
const MAX_PAGES = 10;

export interface PaginatedResult<T> {
  items: T[];
  truncated: boolean;
}

/**
 * Fetch user fills in [startTime, endTime] with forward cursor pagination.
 * Hyperliquid caps userFillsByTime at 2,000 fills per request and 10,000 recent fills overall.
 */
export async function fetchUserFillsRange(
  client: RestClient,
  user: string,
  startTime: number,
  endTime: number,
): Promise<PaginatedResult<UserFill>> {
  const seen = new Set<string>();
  const collected: UserFill[] = [];
  let cursor = startTime;
  let truncated = false;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = await client.getUserFillsByTime({
      user,
      startTime: cursor,
      endTime,
    });

    if (batch.length === 0) {
      break;
    }

    let maxTime = cursor;
    let added = 0;
    for (const fill of batch) {
      const key = `${fill.tid}:${fill.oid}:${fill.time}:${fill.coin}:${fill.sz}`;
      if (!seen.has(key)) {
        seen.add(key);
        collected.push(fill);
        added += 1;
      }
      if (fill.time > maxTime) {
        maxTime = fill.time;
      }
    }

    if (batch.length < PAGE_LIMIT) {
      break;
    }

    if (page === MAX_PAGES - 1 || added === 0) {
      truncated = true;
      break;
    }

    cursor = maxTime > cursor ? maxTime : maxTime + 1;
  }

  collected.sort((a, b) => a.time - b.time);
  return { items: collected, truncated };
}

export async function fetchUserFundingRange(
  client: RestClient,
  user: string,
  startTime: number,
  endTime: number,
): Promise<UserFunding[]> {
  const items = await client.getUserFundingHistory({
    user,
    startTime,
    endTime,
  });
  return items.sort((a, b) => a.time - b.time);
}

export async function fetchUserLedgerRange(
  client: RestClient,
  user: string,
  startTime: number,
  endTime: number,
): Promise<UserNonFundingLedgerUpdate[]> {
  const items = await client.getUserNonFundingLedgerUpdates({
    user,
    startTime,
    endTime,
  });
  return items.sort((a, b) => a.time - b.time);
}
