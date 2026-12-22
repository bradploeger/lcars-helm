// The sizes the frame and the apps have to agree on. frame.css uses the same numbers.

export const railWidth = (textSize) => Math.round(110 + textSize * 3);

/** The part of the screen that belongs to apps, before display scaling. */
export function viewer({ width, height, side, textSize, slim }) {
  const box = slim
    ? { x: 28, y: 0, width: width - 28, height }
    : { x: 12 + railWidth(textSize) + 40, y: 246, width: width - railWidth(textSize) - 64, height: height - 246 - 70 };
  if (side === 'right') box.x = width - box.x - box.width;
  return box;
}

/** How many side segments fit. */
export const railRoom = (height, textSize) => Math.max(3, Math.floor((height - 300 + 6) / (textSize + 24 + 6)));
