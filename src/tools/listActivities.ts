import { z } from 'zod';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MyWhooshClient } from '../clients/mywhoosh.js';
import { asMcpError, McpError } from './utils/toolHelpers.js';

export const method = 'listActivities';
export const description = `List the rides (activities) the user has recorded in MyWhoosh, newest first, 10 per page (MyWhoosh's fixed page size).

Each entry has id, name, sportType, startTime (ISO 8601, UTC), distance (km), duration (hh:mm:ss.sss), avgHeartRate and activityFileId. Pass activityFileId to downloadActivityFile to get the ride's .fit file; entries with downloadable = false have no file.
Returns {page, pageSize, count, hasMore, activities: [...]}. hasMore is false once a page comes back with fewer than 10 rides, or empty past the last page.

Use it to find a specific ride (by date or name) before downloading it. For power analysis of rides already synced elsewhere (Strava, Garmin), those connectors may be simpler; this is the source of truth for what MyWhoosh recorded.`;
export const parameters = z.object({
  page: z.number().int().positive().default(1).describe('Page number, starting at 1 (newest rides first, 10 rides per page)'),
});

// MyWhoosh ignores any page size sent and always returns up to 10 rides per page.
const PAGE_SIZE = 10;

type RawActivity = Record<string, unknown>;

function firstString(item: RawActivity, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === 'string' && value !== '') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function firstNumber(item: RawActivity, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

// The activities endpoint is undocumented; depending on the version the list sits in
// data.results, data or at the top level. Anything else is treated as a changed API.
function extractResults(response: unknown): RawActivity[] {
  const candidates = [
    (response as any)?.data?.results,
    (response as any)?.data,
    (response as any)?.results,
    response,
  ];
  const list = candidates.find(Array.isArray);
  if (!list) {
    throw new McpError(-32603, `Unexpected activities response from MyWhoosh: ${JSON.stringify(response).slice(0, 300)}`);
  }
  return list.filter((item): item is RawActivity => !!item && typeof item === 'object');
}

export function normalizeActivity(item: RawActivity) {
  const activityFileId = firstString(item, 'activityFileId');
  return {
    id: firstString(item, 'id', '_id'),
    name: firstString(item, 'title', 'name'),
    sportType: firstString(item, 'sportType'),
    startTime: firstString(item, 'startDatetime', 'startTime', 'date', 'createdAt'),
    distance: firstNumber(item, 'distance'),
    duration: firstString(item, 'rideDuration', 'duration'),
    avgHeartRate: firstNumber(item, 'heartrate', 'avgHeartRate'),
    activityFileId,
    downloadable: activityFileId !== null,
  };
}

function pageResult(page: number, activities: ReturnType<typeof normalizeActivity>[]): CallToolResult {
  const body = { page, pageSize: PAGE_SIZE, count: activities.length, hasMore: activities.length >= PAGE_SIZE, activities };
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
}

export async function handler(
  args: z.infer<typeof parameters>,
  extra: { client: MyWhooshClient }
): Promise<CallToolResult> {
  try {
    const whooshId = extra.client.getWhooshId();
    if (!whooshId) throw new McpError(-32600, 'Not authenticated');

    const response = await extra.client.post('/rider/profile/activities', {
      baseUrl: 'SERVICE14_V2',
      headers: { 'User-ID': whooshId },
      body: JSON.stringify({ page: args.page, sortDate: 'DESC' }),
    });

    // Past the last page MyWhoosh answers {error: true, message: "Activities not found"}: an empty page, not a failure.
    const message = String((response as any)?.message ?? '');
    if ((response as any)?.error === true && /not found/i.test(message)) {
      return pageResult(args.page, []);
    }
    if ((response as any)?.error === true) {
      throw new McpError(-32603, `MyWhoosh refused the activities request: ${(response as any)?.message ?? 'no message'}`);
    }

    return pageResult(args.page, extractResults(response).map(normalizeActivity));
  } catch (e) {
    if (e instanceof McpError) throw e;
    throw asMcpError(e);
  }
}
