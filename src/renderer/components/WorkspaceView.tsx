import React, { useMemo, useRef, useState } from 'react';
import { collectPanes, findPane } from '@shared/splitTree';
import type { LayoutNode, SplitNode, Workspace } from '@shared/types';
import { PaneView } from './PaneView';
import { PanelErrorBoundary } from './PanelErrorBoundary';
import { PortOfferBar } from './PortOfferBar';

const PANE_ERROR_STYLE: React.CSSProperties = { flex: 1, width: '100%', height: '100%' };

interface Props {
  workspace: Workspace;
  isActiveWorkspace: boolean;
}

export const WorkspaceView: React.FC<Props> = ({ workspace, isActiveWorkspace }) => {
  const totalPanes = useMemo(() => collectPanes(workspace.root).length, [workspace.root]);
  const zoomedPane = useMemo(
    () => (workspace.zoomedPaneId ? findPane(workspace.root, workspace.zoomedPaneId) : null),
    [workspace.root, workspace.zoomedPaneId],
  );

  return (
    <div
      style={{
        display: isActiveWorkspace ? 'flex' : 'none',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        position: 'relative',
      }}
    >
      {zoomedPane ? (
        <PanelErrorBoundary key={zoomedPane.id} name="Pane" style={PANE_ERROR_STYLE}>
          <PaneView
            pane={zoomedPane}
            workspaceId={workspace.id}
            isFocused={isActiveWorkspace}
            isZoomed={true}
            totalPanes={totalPanes}
          />
        </PanelErrorBoundary>
      ) : (
        <LayoutNodeView
          node={workspace.root}
          workspace={workspace}
          isActiveWorkspace={isActiveWorkspace}
          totalPanes={totalPanes}
        />
      )}
      <PortOfferBar workspaceId={workspace.id} ports={workspace.portOffers ?? []} />
    </div>
  );
};

const LayoutNodeView: React.FC<{
  node: LayoutNode;
  workspace: Workspace;
  /** A pane only counts as focused while its workspace is shown, so switching to it focuses it. */
  isActiveWorkspace: boolean;
  totalPanes: number;
}> = ({ node, workspace, isActiveWorkspace, totalPanes }) => {
  if (node.kind === 'pane') {
    return (
      <PanelErrorBoundary name="Pane" style={PANE_ERROR_STYLE}>
        <PaneView
          pane={node}
          workspaceId={workspace.id}
          isFocused={isActiveWorkspace && workspace.focusedPaneId === node.id}
          isZoomed={false}
          totalPanes={totalPanes}
        />
      </PanelErrorBoundary>
    );
  }

  return <SplitNodeView node={node} workspace={workspace} isActiveWorkspace={isActiveWorkspace} totalPanes={totalPanes} />;
};

const SplitNodeView: React.FC<{
  node: SplitNode;
  workspace: Workspace;
  isActiveWorkspace: boolean;
  totalPanes: number;
}> = ({ node, workspace, isActiveWorkspace, totalPanes }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [liveRatio, setLiveRatio] = useState<number | null>(null);

  const ratio = liveRatio ?? node.ratio;
  const isHorizontal = node.direction === 'horizontal';

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;

    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setDragging(true);

    const rect = container.getBoundingClientRect();
    let latestRatio = ratio;

    const onMove = (ev: PointerEvent) => {
      const next = isHorizontal
        ? (ev.clientX - rect.left) / Math.max(1, rect.width)
        : (ev.clientY - rect.top) / Math.max(1, rect.height);
      latestRatio = Math.min(0.88, Math.max(0.12, next));
      setLiveRatio(latestRatio);
    };

    const onUp = () => {
      setDragging(false);
      setLiveRatio(null);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      void window.unimux.setSplitRatio(workspace.id, node.id, latestRatio);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        flexDirection: isHorizontal ? 'row' : 'column',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
      }}
    >
      <div
        style={{
          flexBasis: `${ratio * 100}%`,
          flexGrow: 0,
          flexShrink: 0,
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <LayoutNodeView node={node.first} workspace={workspace} isActiveWorkspace={isActiveWorkspace} totalPanes={totalPanes} />
      </div>

      <div
        onPointerDown={startResize}
        onDoubleClick={() => void window.unimux.equalizeSplits(workspace.id)}
        title="Drag to resize • Double-click to equalize"
        className={`split-handle ${isHorizontal ? 'split-handle-horizontal' : 'split-handle-vertical'} ${dragging ? 'dragging' : ''}`}
      />

      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <LayoutNodeView node={node.second} workspace={workspace} isActiveWorkspace={isActiveWorkspace} totalPanes={totalPanes} />
      </div>
    </div>
  );
};
