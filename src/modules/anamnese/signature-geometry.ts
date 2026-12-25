/**
 * Geometria da assinatura desenhada, separada do canvas para poder ser testada.
 */

export type Point = { x: number; y: number };
export type Stroke = Point[];

/** Traço mínimo, em pixels de tela, para valer como assinatura. Um toque sem
 *  querer ou um pontinho fica muito abaixo; a rubrica mais curta, acima. */
export const MIN_SIGNATURE_LENGTH = 60;

/** Comprimento total do que foi desenhado. */
export function inkLength(strokes: Stroke[]): number {
  let total = 0;
  for (const stroke of strokes) {
    for (let i = 1; i < stroke.length; i++) {
      total += Math.hypot(stroke[i]!.x - stroke[i - 1]!.x, stroke[i]!.y - stroke[i - 1]!.y);
    }
  }
  return total;
}

export function isSignature(strokes: Stroke[]): boolean {
  return inkLength(strokes) >= MIN_SIGNATURE_LENGTH;
}

/**
 * Encolhe a assinatura quando ela não cabe mais na área — o celular girou, a
 * janela estreitou. Sem isto o canvas cortaria o que ficou para fora, e o corte
 * iria para o documento. Mantém a proporção e nunca amplia.
 */
export function fitStrokes(
  strokes: Stroke[],
  width: number,
  height: number,
  margin = 8,
): Stroke[] {
  const points = strokes.flat();
  if (points.length === 0 || width <= margin * 2 || height <= margin * 2) return strokes;

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
  if (minX >= 0 && minY >= 0 && maxX <= width && maxY <= height) return strokes;

  const scale = Math.min(
    1,
    (width - margin * 2) / Math.max(maxX - minX, 1),
    (height - margin * 2) / Math.max(maxY - minY, 1),
  );
  // Fica o mais perto possível de onde foi desenhada, sem sair da área.
  const place = (min: number, max: number, size: number) =>
    Math.min(Math.max(min * scale, margin), size - margin - (max - min) * scale);
  const left = place(minX, maxX, width);
  const top = place(minY, maxY, height);

  return strokes.map((stroke) =>
    stroke.map((p) => ({ x: left + (p.x - minX) * scale, y: top + (p.y - minY) * scale })),
  );
}
