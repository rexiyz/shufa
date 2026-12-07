/**
 * 把常用字画成一张透明底、不透明深灰字的画布，交给原版的 copybook 通道。
 *
 * 注意：原版 copybook shader 用的是 `col*(1 - c.a*k) + c.rgb*k`，
 * 贴图按 premultiplied 处理，所以字必须画成不透明，半透明完全交给
 * Copybook.opacity（uCopy2.z）。透明背景保持 RGB=0，就不会把纸染灰。
 */
const FONT = '"KaiTi", "STKaiti", "Kaiti SC", "楷体", "SimSun", "Songti SC", "Noto Serif CJK SC", serif';

/**
 * @param density 1 = 一个字居中，2 = 2×2，3 = 3×3（同一个字重复，方便反复临摹）
 */
export function glyphCanvas(char: string, w: number, h: number, density: number): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d')!;
  // 保持透明背景：不 fillRect，未绘制处 RGBA 全 0。
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#26231f';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const n = Math.min(3, Math.max(1, Math.round(density)));
  const cellW = w / n;
  const cellH = h / n;
  const size = Math.min(cellW, cellH) * 0.82;
  ctx.font = `600 ${size}px ${FONT}`;
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const x = (col + 0.5) * cellW;
      const y = (row + 0.5) * cellH + size * 0.03;
      ctx.fillText(char, x, y);
    }
  }
  return cv;
}
