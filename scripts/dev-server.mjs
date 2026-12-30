// Servidor de desarrollo/pruebas: sitio estático + Netlify Functions + gateway tipo Supabase.
// Requiere la pila local: scripts/local-stack.sh up
//
//   node scripts/dev-server.mjs            (puerto 8888)
//
// - /.netlify/functions/<nombre>  -> importa netlify/functions/<nombre>.mjs y lo ejecuta (API de Request/Response).
// - /_sb/rest/v1/*  -> PostgREST (traduce apikey sb_secret/sb_publishable a JWT de rol, como el gateway de Supabase).
// - /_sb/auth/v1/*  -> GoTrue.
// - /supabase-config.js se sirve apuntando al gateway local (solo en este servidor).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8888);
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-jwt-token-with-at-least-32-characters-long';
export const LOCAL_SECRET_KEY = 'sb_secret_local_test_key';
export const LOCAL_PUBLISHABLE_KEY = 'sb_publishable_local_test_key';
const REST = process.env.REST_URL || 'http://127.0.0.1:3001';
const AUTH = process.env.AUTH_URL || 'http://127.0.0.1:9999';

const b64 = input => Buffer.from(input).toString('base64url');
function signJwt(role) {
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({ role, iss: 'local-gateway', exp: Math.floor(Date.now() / 1000) + 3600 }));
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

process.env.SUPABASE_URL = `http://127.0.0.1:${PORT}/_sb`;
process.env.SUPABASE_SECRET_KEY = LOCAL_SECRET_KEY;
process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
process.env.URL = `http://localhost:${PORT}`;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.ico': 'image/x-icon' };

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function proxy(req, res, target, stripPrefix) {
  const url = new URL(req.url, 'http://local');
  const upstream = `${target}${url.pathname.replace(stripPrefix, '')}${url.search}`;
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (!['host', 'connection', 'content-length', 'accept-encoding'].includes(key)) headers[key] = value;
  }
  const apikey = String(req.headers.apikey || '');
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const isUserJwt = bearer && bearer !== apikey && bearer.split('.').length === 3;
  if (isUserJwt) headers.authorization = `Bearer ${bearer}`;
  else if (apikey === LOCAL_SECRET_KEY || bearer === LOCAL_SECRET_KEY) headers.authorization = `Bearer ${signJwt('service_role')}`;
  else headers.authorization = `Bearer ${signJwt('anon')}`;
  if (apikey === LOCAL_SECRET_KEY) headers.apikey = signJwt('service_role');
  else if (apikey === LOCAL_PUBLISHABLE_KEY) headers.apikey = signJwt('anon');
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
  const response = await fetch(upstream, { method: req.method, headers, body });
  const responseHeaders = {};
  response.headers.forEach((value, key) => { if (!['content-encoding', 'transfer-encoding', 'content-length', 'connection'].includes(key)) responseHeaders[key] = value; });
  res.writeHead(response.status, responseHeaders);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function runFunction(req, res, name) {
  const file = path.join(root, 'netlify/functions', `${name}.mjs`);
  if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file)) { res.writeHead(404); return res.end('Function not found'); }
  const module = await import(`${pathToFileURL(file).href}?t=${fs.statSync(file).mtimeMs}`);
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
  const request = new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers: req.headers, body });
  const response = await module.default(request, { ip: req.socket.remoteAddress });
  const headers = {};
  response.headers.forEach((value, key) => { headers[key] = value; });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://local');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/supabase-config.js') {
    res.writeHead(200, { 'Content-Type': MIME['.js'] });
    return res.end(`window.YCZ_SUPABASE_CONFIG = { url: 'http://localhost:${PORT}/_sb', publishableKey: '${LOCAL_PUBLISHABLE_KEY}' };`);
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  let file = path.join(root, pathname);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) && fs.existsSync(`${file}.html`)) file += '.html';
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

export const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://local').pathname;
    if (pathname.startsWith('/_sb/rest/v1')) return await proxy(req, res, REST, '/_sb/rest/v1');
    if (pathname.startsWith('/_sb/auth/v1')) return await proxy(req, res, AUTH, '/_sb/auth/v1');
    if (pathname.startsWith('/.netlify/functions/')) return await runFunction(req, res, pathname.split('/').pop());
    return serveStatic(req, res);
  } catch (error) {
    console.error(error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(error?.message || error) }));
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log(`YCZ dev-server en http://localhost:${PORT}`));
}
