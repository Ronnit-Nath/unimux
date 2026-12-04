import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** A centred dialog over a dimmed backdrop. Esc or a click outside closes it (unless `busy`). */
export const Modal: React.FC<{
  title: string;
  icon?: React.ReactNode;
  width?: number;
  busy?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, icon, width = 520, busy, onClose, children }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  // E12: closing gives the keyboard back to what had it (a button, the terminal).
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (before && before !== document.body && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => {
    // Focus the first field (or the card) so keys go to the dialog, not the terminal.
    // (A selector list would match in document order, so the marked field is looked up first.)
    const card = cardRef.current;
    const first = card?.querySelector<HTMLElement>('[data-autofocus]') ?? card?.querySelector<HTMLElement>('input, button:not([data-modal-close])');
    (first ?? card)?.focus();
  }, []);
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <div
      onClick={close}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
          return;
        }
        // E12: Tab and Shift+Tab stay inside the dialog.
        if (e.key === 'Tab' && cardRef.current) {
          const items = [...cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hasAttribute('disabled'));
          if (!items.length) return;
          const first = items[0];
          const last = items[items.length - 1];
          const active = document.activeElement;
          if (e.shiftKey && (active === first || active === cardRef.current)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: 'rgba(0, 0, 0, 0.58)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: `min(${width}px, 92vw)`,
          maxHeight: '86vh',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          borderRadius: 12,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          outline: 'none',
        }}
      >
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 14 }}>
            {icon}
            <span>{title}</span>
          </span>
          <button type="button" className="icon-btn" data-modal-close aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};
