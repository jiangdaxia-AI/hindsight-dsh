/** Capture before a user disclosure changes layout; restore once, after React commits it.
 * Work inside-out in each scroll root's coordinates so outer scrolling is not
 * mistaken for inner movement. The browser may clamp a root after a collapse;
 * any remaining displacement can then be absorbed by its scrollable ancestors.
 */
export function captureLiveScrollAnchor(anchor: HTMLElement): () => void {
  const doc = anchor.ownerDocument;
  const page = doc.scrollingElement;
  const roots: { element: Element; top: number }[] = [];
  for (let element = anchor.parentElement; element; element = element.parentElement) {
    if (element === page) continue;
    const overflow = doc.defaultView?.getComputedStyle(element).overflowY;
    // Include currently unfilled scroll roots: opening may make them scrollable.
    if (overflow && /^(auto|scroll|overlay|hidden)$/.test(overflow)) {
      roots.push({ element, top: anchor.getBoundingClientRect().top - element.getBoundingClientRect().top });
    }
  }
  if (page) roots.push({ element: page, top: anchor.getBoundingClientRect().top });
  return () => {
    if (!anchor.isConnected) return;
    for (const { element, top } of roots) {
      const current = anchor.getBoundingClientRect().top - (element === page ? 0 : element.getBoundingClientRect().top);
      const delta = current - top;
      if (Math.abs(delta) > 0.5) element.scrollTop += delta;
    }
  };
}
