// 覆盖数据在模块初始化时校验。配置错误时停止启动，避免悄悄改用公开参数。
import('./views/shell/app.js').catch(error => {
  console.error('ReMAP-AIDC 启动失败', error);
  const boot = document.querySelector('#boot .bt');
  if (!boot) return;
  const message = document.createElement('b');
  message.textContent = '启动失败，请检查资源与数据覆盖配置';
  message.setAttribute('role', 'alert');
  const retry = document.createElement('button');
  retry.textContent = '重新加载';
  retry.onclick = () => location.reload();
  boot.replaceChildren(message, retry);
});
