/**
 * 练字外挂的开关状态。只写自己的 localStorage 键，不碰原版任何设置。
 * 原库升级时这个文件可以原样保留。
 */
export interface AddonState {
  /** 笔永远不空墨。 */
  fullInk: boolean;
  /** 恒定含墨量 0…1；1 为完全饱墨（涨墨更明显）。 */
  inkLevel: number;
  /** 在纸上垫一张半透明常用字。 */
  copybook: boolean;
  /** 当前临摹的字。 */
  char: string;
  /** 字帖浓度，对应原版 Copybook.opacity。 */
  opacity: number;
  /** 1 = 单字，2 = 2×2，3 = 3×3。 */
  density: number;
  /** 每次铺一张新纸自动换字。 */
  autoNew: boolean;
  /** 浮层是否展开。默认展开。 */
  open: boolean;
  /** 浮层左上角位置（px）；null = 用默认空白位置。 */
  pos: { x: number; y: number } | null;
}

const KEY = 'hanmo.addons.v2';
const OLD_KEY = 'hanmo.addons.v1';

const defaults: AddonState = {
  fullInk: true,
  inkLevel: 0.85,
  copybook: true,
  char: '永',
  opacity: 0.26,
  density: 1,
  autoNew: true,
  open: true,
  pos: null,
};

export const state: AddonState = (() => {
  try {
    let raw = localStorage.getItem(KEY);
    // 从旧版本迁移：换键时强制回到「默认展开」，其余设置保留。
    const migrating = !raw && !!localStorage.getItem(OLD_KEY);
    if (!raw) raw = localStorage.getItem(OLD_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    return { ...defaults, ...saved, open: migrating ? true : (saved.open ?? true) };
  } catch {
    return { ...defaults };
  }
})();

export function saveState() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* 隐私模式 */ }
}

/**
 * 浮层默认停靠在「顶部工具栏之下、纸张之上」的那条空白带：
 * 水平居中由 overlay 按当前浮层宽度算，这里只给高度。
 * 这条带里没有任何原版控件，砚台 / 毛笔 / 水盂 / 纸也都不被盖住。
 */
export const DEFAULT_TOP = 76;
export const DEFAULT_POS = { x: 20, y: DEFAULT_TOP };
