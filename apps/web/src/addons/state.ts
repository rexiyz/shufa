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
  /**
   * DOM 镜像策略：auto（默认）= 书写时 WebGL 实时直出、静止时才出镜像帧；
   * on = 持续镜像（给不合成 WebGL 图层的宿主）；off = 完全直出，最跟手。
   */
  mirror: 'auto' | 'on' | 'off';
}

const KEY = 'hanmo.addons.v2';
const OLD_KEY = 'hanmo.addons.v1';
/** 布局版本：默认位置从「居中压住纸」改为「靠左半透明」，老位置迁移一次。 */
const LAYOUT_KEY = 'hanmo.addons.layout.v3';
/**
 * 性能版本：texImage2D 根因修好后 WebGL 画布本来就正常显示，
 * DOM 镜像（读回 + JPEG 编码）纯属多余，默认改为「关＝直出」。
 * 老用户存的 auto/on 在这里一次性归零；之后完全尊重用户选择。
 */
const MIRROR_KEY = 'hanmo.addons.mirror.v2';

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
  mirror: 'off', // 直出：零读回、零编码，老设备上最跟手
};

export const state: AddonState = (() => {
  try {
    let raw = localStorage.getItem(KEY);
    // 从旧版本迁移：换键时强制回到「默认展开」，其余设置保留。
    const migrating = !raw && !!localStorage.getItem(OLD_KEY);
    if (!raw) raw = localStorage.getItem(OLD_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    const next: AddonState = { ...defaults, ...saved, open: migrating ? true : (saved.open ?? true) };
    // 只迁移一次：旧默认（或旧拖动位置）会压住纸中央的字，回到新的左上角默认位；
    // 之后用户再拖到哪儿，仍然照常记住。
    if (!localStorage.getItem(LAYOUT_KEY)) {
      next.pos = null;
      localStorage.setItem(LAYOUT_KEY, '1');
    }
    if (!localStorage.getItem(MIRROR_KEY)) {
      next.mirror = 'off';
      localStorage.setItem(MIRROR_KEY, '1');
    }
    return next;
  } catch {
    return { ...defaults };
  }
})();

export function saveState() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* 隐私模式 */ }
}

/**
 * 浮层默认靠左停靠在「顶部工具栏之下、纸张之上」：
 * iPad 竖屏下纸几乎占满宽度，水平居中会把中央的临摹大字整块盖住；
 * 靠左 + 半透明背景后只压左上角一小块米字格，砚台 / 毛笔 / 水盂都不碰。
 */
export const DEFAULT_TOP = 76;
export const DEFAULT_POS = { x: 12, y: DEFAULT_TOP };
