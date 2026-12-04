import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// React 只用在 2D 工作台（src/views/workbench）；3D 和外壳是原生写法
export default defineConfig({ plugins: [react()] });
