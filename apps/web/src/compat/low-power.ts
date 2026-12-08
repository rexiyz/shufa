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

  // 注意：这里以前会强制给浮层加 backdrop-filter:blur(12px)。
  // 在 A9 / WebKit16 上，这块毛玻璃盖在实时 WebGL 画布上，画布每变一帧
  // 都要重算整块模糊 —— 用户反馈「切笔、换字都比新 iPhone 卡」的主因之一。
  // 浮层已改用不透明纯色背景，这里只保留 fatal 页的选区设置。
  const style = document.createElement('style');
  style.textContent = '.fatal{-webkit-user-select:none;user-select:none}';
  document.head.appendChild(style);
}
