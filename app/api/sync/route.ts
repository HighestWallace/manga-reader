import { env } from 'cloudflare:workers';
import { handleSyncRequest } from '../../../lib/server-sync.mjs';
export const dynamic = 'force-dynamic';
const siteOrigin = 'https://komorebi-manga-reader.sure-river-4795.chatgpt.site';
export const GET = (request: Request) => handleSyncRequest(request, env.DB, siteOrigin);
export const POST = (request: Request) => handleSyncRequest(request, env.DB, siteOrigin);
