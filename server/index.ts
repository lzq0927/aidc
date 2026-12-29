// 资产服务：把模型和贴图从前端包里拿出来，单独存、单独发。前端启动时取清单，清单里有的就用真实素材，没有的退回代码生成的外形。
//   GET  /api/health
//   GET  /api/assets/manifest          清单（经过校验；引用了不存在的文件会报出来）
//   GET  /api/assets/files/<路径>      模型 / 贴图文件，带 ETag，长缓存
//   PUT  /api/assets/files/<路径>      上传一个文件（需要令牌）
//   PUT  /api/assets/manifest          替换清单（需要令牌；先校验，引用的文件必须已经上传）
//   其余路径                           构建好的前端（dist/），这样生产环境只起这一个进程
// 写接口默认关闭：只有设置了环境变量 AIDC_ASSET_TOKEN，并且请求带 Authorization: Bearer <令牌> 才能写。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestFiles, parseManifest, type AssetManifest } from '../src/model/assets.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME: Record<string, string> = { '.glb': 'model/gltf-binary', '.hdr': 'image/vnd.radiance', '.jpg': 'image/jpeg', '.png': 'image/png', '.ktx2': 'image/ktx2', '.json': 'application/json; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const ASSET_EXT = new Set(['.glb', '.hdr', '.jpg', '.png', '.ktx2']);
const MAX_UPLOAD = 200 * 1024 * 1024;

export interface Options { assetsDir?: string; distDir?: string; token?: string }

/** 把请求里的相对路径落到 base 目录里；跳出目录的返回 null。 */
export function safeJoin(base: string, rel: string): string | null {
  if (!rel || rel.includes('\0') || !/^[A-Za-z0-9_.\-/]+$/.test(rel)) return null;
  const p = normalize(join(base, rel));
  return p.startsWith(base + sep) ? p : null;
}

export function createApp(opt: Options = {}) {
  const assetsDir = resolve(opt.assetsDir ?? join(ROOT, 'assets')), filesDir = join(assetsDir, 'files'), manifestPath = join(assetsDir, 'manifest.json');
  const distDir = resolve(opt.distDir ?? join(ROOT, 'dist')), token = opt.token ?? process.env.AIDC_ASSET_TOKEN ?? '';

  const json = (res: ServerResponse, code: number, body: unknown) => { const s = JSON.stringify(body); res.writeHead(code, { 'content-type': MIME['.json'], 'content-length': Buffer.byteLength(s), 'cache-control': 'no-cache' }); res.end(s); };
  const allowed = (req: IncomingMessage) => {
    if (!token) return false;
    const got = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')), want = Buffer.from(token);
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const body = (req: IncomingMessage, max: number) => new Promise<Buffer>((ok, bad) => {
    const parts: Buffer[] = []; let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { bad(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts))); req.on('error', bad);
  });
  /** 读清单，并核对它引用的文件都在。 */
  async function loadManifest(): Promise<{ manifest: AssetManifest; missing: string[] }> {
    let raw: string;
    try { raw = await readFile(manifestPath, 'utf8'); } catch { return { manifest: parseManifest({ version: 'aidc-assets.v1', devices: {} }), missing: [] }; }
    const manifest = parseManifest(raw), missing: string[] = [];
    for (const f of manifestFiles(manifest)) { const p = safeJoin(filesDir, f); if (!p || !(await stat(p).then((s) => s.isFile(), () => false))) missing.push(f); }
    return { manifest, missing };
  }
  async function sendFile(req: IncomingMessage, res: ServerResponse, path: string, cache: string) {
    const st = await stat(path).catch(() => null);
    if (!st || !st.isFile()) return false;
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const head = { etag, 'cache-control': cache, 'content-type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); res.end(); return true; }
    const buf = await readFile(path);
    res.writeHead(200, { ...head, 'content-length': buf.length }); res.end(req.method === 'HEAD' ? undefined : buf);
    return true;
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x'), path = decodeURIComponent(url.pathname), m = req.method ?? 'GET';
      if (path === '/api/health') return json(res, 200, { ok: true, writable: !!token });
      if (path === '/api/assets/manifest') {
        if (m === 'GET') {
          const { manifest, missing } = await loadManifest();
          return json(res, 200, { manifest, missing, base: '/api/assets/files/' });
        }
        if (m === 'PUT') {
          if (!allowed(req)) return json(res, token ? 401 : 403, { error: token ? '令牌不对' : '写接口没有开启（没有设置 AIDC_ASSET_TOKEN）' });
          let next: AssetManifest;
          try { next = parseManifest((await body(req, 1024 * 1024)).toString('utf8')); } catch (e) { return json(res, 400, { error: String((e as Error).message) }); }
          const missing: string[] = [];
          for (const f of manifestFiles(next)) { const p = safeJoin(filesDir, f); if (!p || !(await stat(p).then((s) => s.isFile(), () => false))) missing.push(f); }
          if (missing.length) return json(res, 409, { error: '清单引用的文件还没有上传', missing });
          await mkdir(assetsDir, { recursive: true }); await writeFile(manifestPath + '.tmp', JSON.stringify(next, null, 2)); await rename(manifestPath + '.tmp', manifestPath);
          return json(res, 200, { ok: true });
        }
        return json(res, 405, { error: 'method' });
      }
      if (path.startsWith('/api/assets/files/')) {
        const rel = path.slice('/api/assets/files/'.length), file = safeJoin(filesDir, rel);
        if (!file || !ASSET_EXT.has(extname(file).toLowerCase())) return json(res, 400, { error: '文件名不合法；只接受 .glb .hdr .jpg .png .ktx2' });
        if (m === 'GET' || m === 'HEAD') return (await sendFile(req, res, file, 'public, max-age=3600, must-revalidate')) ? undefined : json(res, 404, { error: '没有这个文件' });
        if (m === 'PUT') {
          if (!allowed(req)) return json(res, token ? 401 : 403, { error: token ? '令牌不对' : '写接口没有开启（没有设置 AIDC_ASSET_TOKEN）' });
          let data: Buffer;
          try { data = await body(req, MAX_UPLOAD); } catch { return json(res, 413, { error: '文件超过 200MB' }); }
          if (extname(file).toLowerCase() === '.glb' && data.subarray(0, 4).toString('latin1') !== 'glTF') return json(res, 400, { error: '不是 glTF 二进制文件' });
          await mkdir(dirname(file), { recursive: true }); await writeFile(file + '.tmp', data); await rename(file + '.tmp', file);
          return json(res, 200, { ok: true, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
        }
        return json(res, 405, { error: 'method' });
      }
      if (path.startsWith('/api/')) return json(res, 404, { error: '没有这个接口' });
      if (m !== 'GET' && m !== 'HEAD') return json(res, 405, { error: 'method' });
      // 前端静态文件：带哈希的资源长缓存，入口页不缓存
      const rel = path === '/' ? 'index.html' : path.slice(1), file = safeJoin(distDir, rel);
      if (file && (await sendFile(req, res, file, rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'))) return;
      if (await sendFile(req, res, join(distDir, 'index.html'), 'no-cache')) return;
      json(res, 404, { error: '前端还没有构建：先运行 npm run build' });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: 'internal' }); else res.end();
      console.error(e);
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8091), host = process.env.HOST ?? '127.0.0.1';
  createApp().listen(port, host, () => console.log(`资产服务 http://${host}:${port}（写接口${process.env.AIDC_ASSET_TOKEN ? '已开启' : '关闭'}）`));
}
