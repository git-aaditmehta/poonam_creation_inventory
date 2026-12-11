import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Page switcher at the top-right of a list (agreed 2026-12-11), so Next is reachable without scrolling to the bottom.
 * - A small "‹ 2 / 15 ›" sits above the list, at the right.
 * - Once that one has scrolled out of sight, the same pill floats at the top-right, just under the header.
 * - Changing page (here or at the bottom) jumps back to the top of the list, so the new page starts at its first design.
 * Shows nothing when there is only one page.
 */

const HEADER_H = 60; // .top-header height (index.css)

/** Scroll so the top of the list (the anchor) sits just under the header — only if the user is below it */
export function scrollToListTop(anchor: HTMLElement | null) {
  if (!anchor) return;
  const top = anchor.getBoundingClientRect().top;
  if (top < HEADER_H) window.scrollTo({ top: Math.max(0, window.scrollY + top - HEADER_H - 8) });
}

interface PillProps {
  page: number;
  totalPages: number;
  onGo: (page: number) => void;
  floating?: boolean;
}

const Pill: React.FC<PillProps> = ({ page, totalPages, onGo, floating }) => (
  <div
    className={`top-pager-pill${floating ? ' floating' : ''}`}
    role="navigation"
    aria-label={floating ? 'Pages (floating)' : 'Pages'}
  >
    <button
      type="button"
      className="top-pager-btn"
      disabled={page <= 1}
      onClick={() => onGo(page - 1)}
      aria-label="Previous page"
      title="Previous page"
    >
      <ChevronLeft size={16} />
    </button>
    <span className="top-pager-label">
      {page} / {totalPages}
    </span>
    <button
      type="button"
      className="top-pager-btn"
      disabled={page >= totalPages}
      onClick={() => onGo(page + 1)}
      aria-label="Next page"
      title="Next page"
    >
      <ChevronRight size={16} />
    </button>
  </div>
);

interface TopPagerProps {
  page: number;
  totalPages: number;
  /** Called with the new page number (already kept within 1…totalPages) */
  onPageChange: (page: number) => void;
  /** Becomes the top-of-list marker (this row); the screen's bottom pager jumps up to it with scrollToListTop */
  anchorRef: React.RefObject<HTMLDivElement | null>;
}

export const TopPager: React.FC<TopPagerProps> = ({ page, totalPages, onPageChange, anchorRef }) => {
  const [showFloating, setShowFloating] = useState(false);

  useEffect(() => {
    const el = anchorRef.current;
    if (!el || totalPages <= 1) {
      setShowFloating(false);
      return;
    }
    // Floating copy only while the inline one is scrolled up out of sight (never covers the screen's own buttons)
    const io = new IntersectionObserver(
      ([entry]) => setShowFloating(!entry.isIntersecting && entry.boundingClientRect.top < HEADER_H),
      { rootMargin: `-${HEADER_H}px 0px 0px 0px`, threshold: 0 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [totalPages, anchorRef]);

  if (totalPages <= 1) return null;

  const go = (p: number) => {
    const next = Math.min(totalPages, Math.max(1, p));
    if (next === page) return;
    onPageChange(next);
    scrollToListTop(anchorRef.current);
  };

  return (
    <>
      <div ref={anchorRef} className="top-pager-row">
        <Pill page={page} totalPages={totalPages} onGo={go} />
      </div>
      {showFloating && createPortal(<Pill page={page} totalPages={totalPages} onGo={go} floating />, document.body)}
    </>
  );
};
