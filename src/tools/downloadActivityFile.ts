import { z } from 'zod';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MyWhooshClient } from '../clients/mywhoosh.js';
import { asMcpError, McpError } from './utils/toolHelpers.js';

export const method = 'downloadActivityFile';
export const description = `Get the original .fit file of a ride recorded in MyWhoosh. Take activityFileId from listActivities.

By default it returns {activityFileId, downloadUrl, expiresInSeconds}: a pre-signed storage link to the .fit file. It expires after about 60 seconds (see expiresInSeconds) and gives access to the file to whoever holds it, so fetch it immediately (for example with curl in a shell), never share it, and call this tool again for a fresh link if it has expired.
With includeFile: true it also downloads the file (up to 20 MB) and returns it embedded as a binary resource (mimeType application/vnd.ant.fit), after checking that it really is a FIT file. Only ask for the embedded file when your client can store or process binary resources; it can be several hundred KB.`;
export const parameters = z.object({
  activityFileId: z.string().min(1).max(500).describe('activityFileId of the ride, as returned by listActivities'),
  includeFile: z
    .boolean()
    .default(false)
    .describe('true = also download the .fit and return it embedded; false (default) = only the short-lived download link'),
});

const MAX_FIT_BYTES = 20 * 1024 * 1024;

// The download endpoint hands back a pre-signed S3 URL. Only fetch from S3 over HTTPS, so a
// changed or tampered response can't make the server request arbitrary hosts.
export function isAllowedFileUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password &&
      (url.hostname === 's3.amazonaws.com' || url.hostname.endsWith('.amazonaws.com'));
  } catch {
    return false;
  }
}

function expiresInSeconds(raw: string): number | null {
  const value = new URL(raw).searchParams.get('X-Amz-Expires');
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

// Header check only (size byte, ".FIT" signature, declared length); CRCs are left to FIT decoders.
export function checkFitHeader(bytes: Uint8Array): string | null {
  if (bytes.length < 14) return 'file is too short to be a FIT file';
  const headerSize = bytes[0];
  if (headerSize !== 12 && headerSize !== 14) return `unexpected FIT header size ${headerSize}`;
  if (String.fromCharCode(...bytes.slice(8, 12)) !== '.FIT') return 'missing ".FIT" signature';
  const dataSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  if (headerSize + dataSize + 2 > bytes.length) return 'file is shorter than its FIT header declares';
  return null;
}

async function fetchFit(url: string): Promise<Uint8Array> {
  // 'manual' so a redirect is never followed (Workers has no 'error' mode); any 3xx fails the ok check.
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60000) });
  if (!response.ok) {
    throw new McpError(-32603, `Storage returned HTTP ${response.status} for the .fit file; request a new link`);
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_FIT_BYTES) throw new McpError(-32603, `The .fit file is larger than ${MAX_FIT_BYTES} bytes`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_FIT_BYTES) throw new McpError(-32603, `The .fit file is larger than ${MAX_FIT_BYTES} bytes`);
  return bytes;
}

export async function handler(
  args: z.infer<typeof parameters>,
  extra: { client: MyWhooshClient }
): Promise<CallToolResult> {
  try {
    const whooshId = extra.client.getWhooshId();
    if (!whooshId) throw new McpError(-32600, 'Not authenticated');

    const response = (await extra.client.post('/rider/profile/download-activity-file', {
      baseUrl: 'SERVICE14_V2',
      headers: { 'User-ID': whooshId },
      body: JSON.stringify({ key: whooshId, fileId: args.activityFileId }),
    })) as { error?: boolean; message?: string; data?: unknown };

    if (response?.error === true || typeof response?.data !== 'string') {
      throw new McpError(-32603, `MyWhoosh did not return a file for ${args.activityFileId}: ${response?.message ?? JSON.stringify(response).slice(0, 200)}`);
    }
    const downloadUrl = response.data;
    if (!isAllowedFileUrl(downloadUrl)) {
      throw new McpError(-32603, 'MyWhoosh returned a download link outside Amazon S3; refusing to use it');
    }

    const summary = { activityFileId: args.activityFileId, downloadUrl, expiresInSeconds: expiresInSeconds(downloadUrl) };
    if (!args.includeFile) {
      return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] };
    }

    const bytes = await fetchFit(downloadUrl);
    const problem = checkFitHeader(bytes);
    if (problem) throw new McpError(-32603, `Downloaded file is not a valid FIT file: ${problem}`);

    return {
      content: [
        { type: 'text', text: JSON.stringify({ ...summary, sizeBytes: bytes.length }, null, 2) },
        {
          type: 'resource',
          resource: {
            uri: `mywhoosh://activities/${encodeURIComponent(args.activityFileId)}.fit`,
            mimeType: 'application/vnd.ant.fit',
            blob: Buffer.from(bytes).toString('base64'),
          },
        },
      ],
    };
  } catch (e) {
    if (e instanceof McpError) throw e;
    throw asMcpError(e);
  }
}
