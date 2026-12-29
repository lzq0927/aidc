// 资产服务：清单和文件能取到；路径不能跳出资产目录；没有令牌不能写；清单引用了没上传的文件会被拒绝。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp, safeJoin } from '../../server/index.ts';
import { manifestFiles, parseManifest } from '../../src/model/assets.ts';

let dir = '', base = '', srv: ReturnType<typeof createApp>;
const T = 'test-token-123', auth = { authorization: `Bearer ${T}` };
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aidc-assets-'));
  await mkdir(join(dir, 'files', 'tex'), { recursive: true }); await writeFile(join(dir, 'files', 'tex', 'a.jpg'), 'jpgdata');
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ version: 'aidc-assets.v1', devices: {}, scene: { materials: { pad: { map: 'tex/a.jpg', normal: 'tex/none.jpg', tile: 6, source: 'test' } } } }));
  srv = createApp({ assetsDir: dir, distDir: join(dir, 'nodist'), token: T });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise((ok) => srv.close(ok)); await rm(dir, { recursive: true, force: true }); });

describe('资产服务', () => {
  it('取清单，缺的文件列出来', async () => {
    const r = await (await fetch(base + '/api/assets/manifest')).json();
    expect(r.manifest.scene.materials.pad.tile).toBe(6); expect(r.missing).toEqual(['tex/none.jpg']); expect(r.base).toBe('/api/assets/files/');
  });
  it('取文件：类型、ETag、304', async () => {
    const r = await fetch(base + '/api/assets/files/tex/a.jpg');
    expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/jpeg'); expect(await r.text()).toBe('jpgdata');
    const r2 = await fetch(base + '/api/assets/files/tex/a.jpg', { headers: { 'if-none-match': r.headers.get('etag')! } });
    expect(r2.status).toBe(304);
    expect((await fetch(base + '/api/assets/files/tex/zz.jpg')).status).toBe(404);
  });
  it('路径不能跳出资产目录，扩展名受限', async () => {
    expect(safeJoin('/a/b', '../c.jpg')).toBeNull(); expect(safeJoin('/a/b', 'x/../../c.jpg')).toBeNull(); expect(safeJoin('/a/b', 'x/c.jpg')).toBe('/a/b/x/c.jpg');
    expect((await fetch(base + '/api/assets/files/..%2fmanifest.json')).status).toBe(400);   // 编码过的 ../ 客户端不会规整，要由服务端挡住
    expect((await fetch(base + '/api/assets/files/tex/a.exe')).status).toBe(400);
  });
  it('没有令牌不能写；令牌对了可以上传', async () => {
    expect((await fetch(base + '/api/assets/files/tex/b.jpg', { method: 'PUT', body: 'x' })).status).toBe(401);
    expect((await fetch(base + '/api/assets/files/tex/b.jpg', { method: 'PUT', body: 'x', headers: { authorization: 'Bearer wrong-token-000' } })).status).toBe(401);
    const ok = await fetch(base + '/api/assets/files/tex/b.jpg', { method: 'PUT', body: 'bbb', headers: auth });
    expect(ok.status).toBe(200); expect((await ok.json()).bytes).toBe(3);
    expect((await fetch(base + '/api/assets/files/dev/x.glb', { method: 'PUT', body: 'notgltf', headers: auth })).status).toBe(400);
  });
  it('替换清单：不合法的拒绝；引用了没上传的文件拒绝；合法的落盘', async () => {
    const put = (b: unknown) => fetch(base + '/api/assets/manifest', { method: 'PUT', body: JSON.stringify(b), headers: auth });
    expect((await put({ version: 'x' })).status).toBe(400);
    expect((await put({ version: 'aidc-assets.v1', devices: { rack: { file: 'dev/rack.glb', size: [0.6, 2.25, 1.4], route: 'vendor', source: 's' } } })).status).toBe(409);
    expect((await put({ version: 'aidc-assets.v1', devices: {}, scene: { materials: { pad: { map: 'tex/b.jpg', tile: 3, source: 's' } } } })).status).toBe(200);
    expect(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')).scene.materials.pad.tile).toBe(3);
  });
  it('没开令牌的服务，写接口返回 403', async () => {
    const s = createApp({ assetsDir: dir, token: '' }); await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/assets/files/tex/c.jpg`, { method: 'PUT', body: 'x' });
    expect(r.status).toBe(403); await new Promise((ok) => s.close(ok));
  });
});

describe('仓库里的清单', () => {
  it('合法，引用的文件都在', async () => {
    const m = parseManifest(await readFile('assets/manifest.json', 'utf8'));
    for (const f of manifestFiles(m)) expect((await readFile(join('assets/files', f))).length).toBeGreaterThan(1000);
    expect(() => parseManifest({ version: 'aidc-assets.v1', devices: {}, scene: { materials: { x: { map: '../a.jpg', tile: 1, source: 's' } } } })).toThrow();
  });
});
