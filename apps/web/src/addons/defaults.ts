/**
 * 「默认最沉稳、最防抖」——只写原版本来就读取的 localStorage 键，不改任何原版逻辑。
 *
 * 原版 DeskSession 从 `hanmo.pressure` / `hanmo.stabilizer` 读初值，默认 0.35 / 0.25。
 * 笔面板里：压感滑块左端「沉稳」= 0，防抖滑块右端「强」= 1。
 *
 * 这里用一次性标记：没打过标记就把这两个键设成 0 / 1（包括把旧值拉过来），
 * 之后用户自己怎么调都保留 —— 是「默认」，不是「锁死」。
 * 执行时机在 main.ts 顶层 import 阶段，早于 new App() / new DeskSession()。
 */
const DONE = 'hanmo.addons.defaults.v1';

export const STEADY_PRESSURE = 0;   // 最沉稳
export const MAX_STABILIZER = 1;    // 最防抖

export function installDefaults() {
  try {
    if (localStorage.getItem(DONE)) return;
    localStorage.setItem('hanmo.pressure', JSON.stringify(STEADY_PRESSURE));
    localStorage.setItem('hanmo.stabilizer', JSON.stringify(MAX_STABILIZER));
    localStorage.setItem(DONE, '1');
  } catch {
    // 隐私模式 / 存储被禁用：外挂其余功能照常，只是拿不到默认笔感。
  }
}

/** 给自检和浮层用：当前是否已经是最沉稳 + 最防抖。 */
export function steadyState(): { pressure: number; stabilizer: number } {
  const num = (k: string, fallback: number) => {
    try {
      const v = localStorage.getItem(`hanmo.${k}`);
      return v === null ? fallback : (JSON.parse(v) as number);
    } catch { return fallback; }
  };
  return { pressure: num('pressure', 0.35), stabilizer: num('stabilizer', 0.25) };
}
