import { useEffect, useRef, useState } from "react";

/** Make everything outside `element` unreachable. Returns what was changed. */
function inertAround(element: HTMLElement): HTMLElement[] {
  const changed: HTMLElement[] = [];
  for (let node = element; node !== document.body && node.parentElement; ) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert) continue;
      sibling.inert = true;
      changed.push(sibling);
    }
    node = node.parentElement;
  }
  return changed;
}

/**
 * Lets one element cover the window: the rest of the page is inert and cannot
 * scroll, and Escape closes the popover first, then leaves.
 */
export function useFullView({
  popoverOpen,
  closePopover,
}: {
  popoverOpen: boolean;
  closePopover: () => void;
}) {
  const [full, setFull] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pageScroll = useRef(0);
  const wasFull = useRef(false);

  const toggle = () => {
    // Read before the frame leaves the flow and the page gets shorter.
    if (!full) pageScroll.current = window.scrollY;
    setFull(!full);
  };

  useEffect(() => {
    if (!full || !frame.current) return;
    const page = document.documentElement;
    const overflow = page.style.overflow;
    page.style.overflow = "hidden";
    const hidden = inertAround(frame.current);
    return () => {
      for (const element of hidden) element.inert = false;
      page.style.overflow = overflow;
    };
  }, [full]);

  // Not in the cleanup above: that also runs on the way to another page, which
  // must not be scrolled or focused. Declared after it, so nothing is inert now.
  useEffect(() => {
    if (wasFull.current && !full) {
      window.scrollTo(0, pageScroll.current);
      button.current?.focus({ preventScroll: true });
    }
    wasFull.current = full;
  }, [full]);

  useEffect(() => {
    if (!full) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // A drag or the popover that used this Escape has marked it as handled.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (popoverOpen) closePopover();
      else setFull(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return { full, toggle, frame, button };
}
