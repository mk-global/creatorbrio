/**
 * Sets the size of words by measuring them where they are drawn (#614). It
 * runs in the page that shows the design, the painter's as well as the
 * editor's, so both answer the same. It is sent to the painter's page as it
 * is written, so nothing outside it may be used.
 */
export interface Words {
  id: string;
  size: number;
  /** The text says itself where its lines end. */
  broken: boolean;
  may: boolean;
}
export interface Sized {
  id: string;
  size: number;
  over: boolean;
  /** In pixels, from where the design begins. */
  box: { x: number; y: number; width: number; height: number };
}

export function sizeWords(within: ParentNode | null, items: Words[], fill: boolean): Sized[] {
  return items.map(({ id, size, broken, may }) => {
    const layer = (within ?? document).querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
    const said = layer.querySelector<HTMLElement>("[data-words]")!;
    const line = said.parentElement!;
    const [w, h] = [layer.offsetWidth, layer.offsetHeight];
    const fits = (s: number) => {
      line.style.fontSize = `${s}px`;
      // Where the text says how its lines break, nothing else breaks them.
      line.style.whiteSpace = broken ? "pre" : "pre-wrap";
      return said.offsetWidth <= w + 1 && line.offsetHeight <= h + 1;
    };
    let best = size;
    if (may && (fill || !fits(size))) {
      let [low, high] = [10, fill ? 600 : size];
      while (high - low > 0.5) {
        const middle = (low + high) / 2;
        if (fits(middle)) low = middle;
        else high = middle;
      }
      best = Math.floor(low);
    }
    const over = !fits(best);
    line.style.whiteSpace = "pre-wrap";
    const { x, y, width, height } = said.getBoundingClientRect();
    return { id, size: best, over, box: { x, y, width, height } };
  });
}
