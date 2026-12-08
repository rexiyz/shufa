/**
 * 轻量模式：只给真正需要的老设备降像素比。
 * main 分支也带这一层，所以新设备 / 桌面浏览器必须零影响。
 *
 * iPad 第五代（A9，2048×1536 @2x）上整屏 WebGL + 液态玻璃 + 洇墨会明显掉帧，
 * 把 devicePixelRatio 收敛到 1，像素量降到 1/4；笔触按 cm 布局，手感不变。
 */
export function installLowPowerMode() {
  const ua = navigator.userAgent;
  // iPadOS 16.x 及更早的 iOS 设备（iPad 5 最高就停在 16.7.x）；
  // iPadOS 17+ / 桌面 Safari / Chrome 一律不动。
  const oldIOS = /iPad|iPhone|iPod/.test(ua) && /(?:CPU OS|iPhone OS) (?:1[0-6])_/.test(ua);
  const forced = new URLSearchParams(location.search).has('lowpower');
  const fullFX = new URLSearchParams(location.search).has('fullfx');

  if ((oldIOS || forced) && !fullFX && (window.devicePixelRatio || 1) > 1) {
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
  // 这条对所有浏览器都无害，始终加。
  const style = document.createElement('style');
  style.textContent =
    '#hanmo-addons{-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}' +
    '.fatal{-webkit-user-select:none;user-select:none}';
  document.head.appendChild(style);
}
