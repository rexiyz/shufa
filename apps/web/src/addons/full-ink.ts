/**
 * 「一直满墨」外挂：运行时接管耗墨，不改原版任何源码。
 *
 * 做法：
 *  1. 把 StrokeEngine.prototype.consume 包一层，开着外挂时不消耗墨；
 *  2. 砚边逼墨 / 涮笔 / 蘸墨仍在跑（砚台动画完整保留），只是调用后立刻把墨量拉回；
 *  3. 一个轻定时器兜底，防止以后原库新增别的减墨路径。
 *
 * 全部是运行时包装，关闭开关即恢复原行为；不 import 任何原版类，
 * 原库升级后即使方法改名也只是失效、不会让构建挂掉。
 */
import { state } from './state';

const WRAPPED = '__hanmoAddonWrappedBrush';
const CONSUME = '__hanmoAddonConsumePatched';
const TIMER = '__hanmoAddonTimer';

type Desk = any;

export function applyFullInk(desk: Desk) {
  const brush = desk?.session?.brushState;
  const paper = desk?.paper;
  if (!brush || !paper) return;

  // 1. 每个笔画都会 new StrokeEngine，但原型是同一个。
  const engine = paper.engine;
  const proto = engine ? Object.getPrototypeOf(engine) : null;
  if (proto && typeof proto.consume === 'function' && !(proto as any)[CONSUME]) {
    const original = proto.consume;
    proto.consume = function (area: number) {
      if (state.fullInk) return;
      return original.call(this, area);
    };
    (proto as any)[CONSUME] = true;
  }

  // 2. 砚台 / 水盂的动效照常，只是墨量立刻回到设定值。
  if (!(brush as any)[WRAPPED]) {
    for (const name of ['scrape', 'rinse', 'dip']) {
      const original = brush[name];
      if (typeof original !== 'function') continue;
      brush[name] = (...args: unknown[]) => {
        const result = original.apply(brush, args);
        if (state.fullInk) brush.load = state.inkLevel;
        return result;
      };
    }
    (brush as any)[WRAPPED] = true;
  }

  // 3. 兜底；书桌关掉时自动清掉。
  if (!(desk as any)[TIMER]) {
    const id = window.setInterval(() => {
      if (desk.disposed) { clearInterval(id); (desk as any)[TIMER] = 0; return; }
      if (state.fullInk) brush.load = state.inkLevel;
    }, 150);
    (desk as any)[TIMER] = id;
  }

  if (state.fullInk) brush.load = state.inkLevel;
}
