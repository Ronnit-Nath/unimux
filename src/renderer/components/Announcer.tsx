import React, { useEffect, useRef, useState } from 'react';
import { announcementsFor } from '@shared/announcements';
import type { MuxStateSnapshot } from '@shared/types';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * E12: screen reader announcements for agent state changes ("api-refactor is waiting: apply
 * edit?"). Two visually hidden live regions: assertive for waiting / error, polite otherwise.
 * Setting: announceStates.
 */
export const Announcer: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const prev = useRef<MuxStateSnapshot | null>(null);
  const [polite, setPolite] = useState('');
  const [assertive, setAssertive] = useState('');

  useEffect(() => {
    if (!snapshot) return;
    const before = prev.current;
    prev.current = snapshot;
    if (snapshot.settings.announceStates === false) return;
    const list = announcementsFor(before, snapshot);
    const urgent = list.filter((a) => a.urgent).map((a) => a.text);
    const calm = list.filter((a) => !a.urgent).map((a) => a.text);
    if (urgent.length) setAssertive(urgent.join('. '));
    if (calm.length) setPolite(calm.join('. '));
  }, [snapshot]);

  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {polite}
      </div>
      <div className="sr-only" aria-live="assertive" aria-atomic="true">
        {assertive}
      </div>
    </>
  );
};
