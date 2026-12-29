import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// React 只用在 2D 工作台（src/views/workbench）；3D 和外壳是原生写法
// 开发和预览都用 8090（原来是 Vite 默认的 5173）；被占用时自动顺延。临时换端口：npm run dev -- --port 端口号
export default defineConfig({ plugins: [react()], server: { port: 8090, proxy: { '/api': 'http://127.0.0.1:8091' } }, preview: { port: 8090, proxy: { '/api': 'http://127.0.0.1:8091' } } });
