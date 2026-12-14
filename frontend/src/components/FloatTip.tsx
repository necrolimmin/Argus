import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const GAP = 12;
const EDGE = 8;

/**
 * A hover card that follows the pointer. It lives in document.body, because
 * pages keep a transform from their entrance animation and a fixed box inside
 * one is placed against the page, not the screen. It sits above the pointer
 * when there is room, below it otherwise, and never past the window's edges.
 */
export function FloatTip({ x, y, className = "", children }: { x: number; y: number; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.min(Math.max(x - width / 2, EDGE), Math.max(EDGE, window.innerWidth - width - EDGE));
    const above = y - GAP - height;
    const top = above >= EDGE ? above : Math.min(y + GAP + 8, Math.max(EDGE, window.innerHeight - height - EDGE));
    setPos({ left, top });
  }, [x, y, children]);

  return createPortal(
    <div
      ref={ref}
      className={`float-tip ${className}`}
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}
