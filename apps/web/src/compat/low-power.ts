/**
 * iPad 第五代（A9 / 2048×1536 @2x）的轻量模式。
 * 原版把像素比封顶在 2，整屏 WebGL 加上液态玻璃、雪、洇墨在 A9 上会明显掉帧。
 * 把 devicePixelRatio 收敛到 1，像素量降到 1/4，笔触手感不变（原版按 cm 布局，
 * 只是少画一些像素）。加 ?fullfx 可以关掉这个降级。
 */
export function installLowPowerMode() {
  const fullFX = new URLSearchParams(location.search).has('fullfx');
  if (!fullFX && (window.devicePixelRatio || 1) > 1) {
    try {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        get: () => 1,
      });
    } catch {
      // 只读实现：放弃降级，功能照常
    }
  }

  // iOS Safari 16 需要 -webkit- 前缀才认 backdrop-filter（练字外挂的浮层）。
  const style = document.createElement('style');
  style.textContent =
    '#hanmo-addons{-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}' +
    '.fatal{-webkit-user-select:none;user-select:none}';
  document.head.appendChild(style);
}
