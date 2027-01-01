// 布局在模块加载时确定。默认给测试用 POD 布局；要测图纸布局的文件在 vi.hoisted 里改成 'wuhu'。
(globalThis as any).__AIDC_LAYOUT__ ??= 'pod';
