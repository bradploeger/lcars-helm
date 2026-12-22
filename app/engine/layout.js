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

/** What to call each screen, by where it is from the main one. Takes and keeps the order of `displays`. */
export function screenNames(displays, main) {
  const middle = ({ bounds: b }) => [b.x + b.width / 2, b.y + b.height / 2];
  const [mx, my] = middle(main);
  const used = {};
  return displays.map((d) => {
    if (d.id === main.id) return 'main screen';
    const [x, y] = middle(d).map((n, i) => n - [mx, my][i]);
    const name = Math.abs(x) >= Math.abs(y) ? (x < 0 ? 'left screen' : 'right screen') : y < 0 ? 'upper screen' : 'lower screen';
    used[name] = (used[name] ?? 0) + 1;
    return used[name] > 1 ? `${name} ${used[name]}` : name;
  });
}

/** How many side segments fit. */
export const railRoom = (height, textSize) => Math.max(3, Math.floor((height - 300 + 6) / (textSize + 24 + 6)));
