import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { useMuxStore } from '@renderer/store/useMuxStore';

/** A short message at the bottom of the window (e.g. why a folder couldn't be opened). Goes after 8 s. */
export const Notice: React.FC = () => {
  const notice = useMuxStore((s) => s.notice);
  const show = useMuxStore((s) => s.showNotice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => show(null), 8000);
    return () => clearTimeout(t);
  }, [notice, show]);
  if (!notice) return null;
  return (
    <div role="status" data-notice className="app-notice">
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{notice.text}</span>
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => show(null)}>
        <X size={13} />
      </button>
    </div>
  );
};
