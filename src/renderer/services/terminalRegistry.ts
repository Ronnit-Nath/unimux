import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { findFileLinks, type FileLink } from '@shared/fileLinks';
import { lastContentRow, logicalLines, trimTrailingEmpty } from '@shared/bufferText';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { buildShortcutMap, matchShortcut, type ShortcutMap } from '@shared/shortcuts';
import { terminalFontFamily } from '@shared/typography';
import type { AppSettings, TerminalSurface, ThemePalette } from '@shared/types';
import type { WindowsPty } from '@shared/windowsPty';
import { useMuxStore } from '../store/useMuxStore';
import { routeTerminalInput } from './broadcast';
import { effectiveCursorBlink } from './motion';

/** E5: how far from the expected line a jump looks (new output pushes lines up; the window may lag a little). */
const REVEAL_SEARCH_UP = 500;
const REVEAL_SEARCH_DOWN = 3;

interface TerminalEntry {
  surfaceId: string;
  terminal: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  webglAddon: WebglAddon | null;
  hostEl: HTMLDivElement;
  opened: boolean;
  /**
   * 'pending' while waiting for main's replay: live chunks are buffered, then those already
   * in the replay (seq <= replaySeq) are dropped.
   */
  attach: 'none' | 'pending' | 'done';
  replaySeq: number;
  /** Bumped when the pane's PTY is replaced (B4 restart), so a stale attach is dropped. */
  attachGen: number;
  pendingChunks: Array<{ data: string; seq: number }>;
  resizeTimer: number | null;
  /** Sized to its pane at least once (fit). */
  fitted: boolean;
  /** A replay is being parsed at the host's size: fit() waits for it (writeReplay). */
  replaying: boolean;
  lastCols: number;
  lastRows: number;
}

class TerminalRegistry {
  private entries = new Map<string, TerminalEntry>();
  private currentSettings: AppSettings | null = null;
  /** ConPTY option from the host's snapshot: new terminals get it (see windowsPtyFor). */
  private windowsPty: WindowsPty | undefined;
  private onLinkClick: ((url: string, surfaceId: string) => void) | null = null;
  /** E6: Ctrl+click on a file:line link. */
  private onFileLink: ((surfaceId: string, link: FileLink) => void) | null = null;
  private shortcutMap: ShortcutMap = buildShortcutMap();
  /** E12: reduced motion: no blinking cursor. */
  private reducedMotion = false;

  setReducedMotion(on: boolean): void {
    if (on === this.reducedMotion) return;
    this.reducedMotion = on;
    if (this.currentSettings) {
      for (const entry of this.entries.values()) entry.terminal.options.cursorBlink = effectiveCursorBlink(this.currentSettings, on);
    }
  }

  /** E7: Esc is the stop-broadcast shortcut while broadcast is on (the same mode main uses). */
  private broadcastOn = false;

  setBroadcastMode(on: boolean): void {
    if (on === this.broadcastOn) return;
    this.broadcastOn = on;
    this.shortcutMap = buildShortcutMap(this.shortcutOverrides ?? {}, { broadcast: on });
  }
  private shortcutOverrides: AppSettings['shortcuts'] | undefined;

  constructor() {
    // Main writes the "[Process exited ...]" notice into the stream itself.
    window.unimux.onPtyReset?.((surfaceId) => this.resetPty(surfaceId));
    window.unimux.onPtyData((surfaceId, data, seq) => {
      const entry = this.entries.get(surfaceId);
      if (!entry) return; // not mounted: the replay on attach will include it
      if (entry.attach === 'pending') {
        entry.pendingChunks.push({ data, seq });
      } else if (seq > entry.replaySeq) {
        entry.terminal.write(data);
      }
    });
  }

  /** The host's PTYs are ConPTY: xterm must grow like ConPTY does, or a resize overwrites output. */
  setWindowsPty(windowsPty: WindowsPty | undefined): void {
    if (JSON.stringify(windowsPty) === JSON.stringify(this.windowsPty)) return;
    this.windowsPty = windowsPty;
    for (const entry of this.entries.values()) entry.terminal.options.windowsPty = windowsPty ?? {};
  }

  setLinkHandler(handler: (url: string, surfaceId: string) => void): void {
    this.onLinkClick = handler;
  }

  setFileLinkHandler(handler: (surfaceId: string, link: FileLink) => void): void {
    this.onFileLink = handler;
  }

  getOrCreate(surface: TerminalSurface, settings: AppSettings, theme: ThemePalette): TerminalEntry {
    this.currentSettings = settings;
    const existing = this.entries.get(surface.id);
    if (existing) {
      return existing;
    }

    const hostEl = document.createElement('div');
    hostEl.className = 'terminal-host';

    // From the latest snapshot even when App's effect hasn't run yet: a terminal fitted before
    // it had the ConPTY option could lose lines on its first resize.
    const windowsPty = this.windowsPty ?? useMuxStore.getState().snapshot?.windowsPty;
    const terminal = new Terminal({
      allowProposedApi: true,
      fontFamily: terminalFontFamily(settings),
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      cursorStyle: settings.cursorStyle,
      cursorBlink: effectiveCursorBlink(settings, this.reducedMotion),
      scrollback: settings.scrollback,
      ...(windowsPty ? { windowsPty } : {}),
      theme: theme.terminal,
      macOptionIsMeta: true,
      rightClickSelectsWord: true,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const unicodeAddon = new Unicode11Addon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      if (this.onLinkClick) {
        this.onLinkClick(uri, surface.id);
      } else {
        window.unimux.openExternalUrl(uri);
      }
    });

    terminal.loadAddon(fitAddon);
    terminal.loadAddon(searchAddon);
    terminal.loadAddon(unicodeAddon);
    terminal.unicode.activeVersion = '11';
    terminal.loadAddon(webLinksAddon);
    // E6: file paths with a line number (src/a.ts:42:7) open in the editor on Ctrl+click.
    terminal.registerLinkProvider?.({
      provideLinks: (y, callback) => {
        const text = terminal.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
        const links = findFileLinks(text).map((link) => ({
          text: text.slice(link.start, link.end),
          range: { start: { x: link.start + 1, y }, end: { x: link.end, y } },
          decorations: { pointerCursor: true, underline: true },
          activate: (event: MouseEvent) => {
            if (event.ctrlKey || event.metaKey) this.onFileLink?.(surface.id, link);
          },
        }));
        callback(links.length > 0 ? links : undefined);
      },
    });

    terminal.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown') return true;
      const ctrl = ev.ctrlKey || ev.metaKey;
      const shift = ev.shiftKey;
      const alt = ev.altKey;
      const key = ev.key.toLowerCase();

      // App shortcuts come from the same map main intercepts with, so a key is either an
      // app shortcut (main handles it; xterm must not) or goes to the terminal.
      const shortcut = matchShortcut(this.shortcutMap, {
        key: ev.key,
        code: ev.code,
        ctrl: ev.ctrlKey,
        meta: ev.metaKey,
        shift,
        alt,
      });
      if (shortcut?.scope === 'app') return false;

      // Terminal-local copy / paste
      if (shortcut?.action === 'copy') {
        const sel = terminal.getSelection();
        if (sel) void navigator.clipboard.writeText(sel);
        return false;
      }
      if (shortcut?.action === 'paste') {
        void this.pasteFromClipboard(surface.id);
        return false;
      }
      if (this.currentSettings?.smartCopyPaste && ctrl && !shift && !alt && key === 'c') {
        const sel = terminal.getSelection();
        if (sel) {
          void navigator.clipboard.writeText(sel);
          terminal.clearSelection();
          return false;
        }
        return true; // Allow SIGINT ^C when nothing is selected
      }
      if (this.currentSettings?.smartCopyPaste && ctrl && !shift && !alt && key === 'v') {
        void this.pasteFromClipboard(surface.id);
        return false;
      }

      return true;
    });

    terminal.onSelectionChange(() => {
      if (this.currentSettings?.copyOnSelect && terminal.hasSelection()) {
        const sel = terminal.getSelection();
        if (sel) void navigator.clipboard.writeText(sel);
      }
    });

    // E7: while broadcast input is on, a chosen pane's input goes to every chosen pane.
    terminal.onData((data) => routeTerminalInput(surface.id, data));

    const entry: TerminalEntry = {
      surfaceId: surface.id,
      terminal,
      fitAddon,
      searchAddon,
      webglAddon: null,
      hostEl,
      opened: false,
      attach: 'none',
      attachGen: 0,
      replaySeq: 0,
      pendingChunks: [],
      resizeTimer: null,
      fitted: false,
      replaying: false,
      lastCols: 80,
      lastRows: 24,
    };

    this.entries.set(surface.id, entry);
    void this.attachToPty(entry);
    return entry;
  }

  /** Main already runs this terminal's PTY; fetch its screen, then follow live output. */
  /**
   * The replay is laid out for the host's screen size. Written at another height, this
   * terminal's viewport would start on a different line than ConPTY's, and ConPTY's next repaint
   * would overwrite lines (seen after a C2 restore: the new shell's 24 rows vs a 35-row pane).
   * So it's written at the host's size; a fitted terminal then returns to its own size, which
   * in ConPTY mode keeps the top line, as ConPTY does when the PTY gets that size.
   */
  private writeReplay(entry: TerminalEntry, replay: string, cols?: number, rows?: number): void {
    const term = entry.terminal;
    const own = { cols: term.cols, rows: term.rows };
    if (!cols || !rows || (cols === own.cols && rows === own.rows)) {
      term.write(replay);
      return;
    }
    const fitted = entry.fitted;
    entry.replaying = true;
    term.resize(cols, rows);
    term.write(replay, () => {
      entry.replaying = false;
      // Not fitted yet: fit() below gives it its pane's size (and the PTY too).
      if (fitted) term.resize(own.cols, own.rows);
      this.fit(entry.surfaceId);
    });
  }

  private async attachToPty(entry: TerminalEntry): Promise<void> {
    if (entry.attach !== 'none') return;
    entry.attach = 'pending';
    const gen = entry.attachGen;
    try {
      const { replay, seq, cols, rows } = await window.unimux.ptyAttach(entry.surfaceId);
      if (this.entries.get(entry.surfaceId) !== entry || entry.attachGen !== gen) return;
      if (replay) this.writeReplay(entry, replay, cols, rows);
      entry.replaySeq = seq;
    } catch {
      // Main unreachable: show live output from now on.
    }
    entry.attach = 'done';
    for (const chunk of entry.pendingChunks) {
      if (chunk.seq > entry.replaySeq) entry.terminal.write(chunk.data);
    }
    entry.pendingChunks = [];
  }

  /**
   * B4: main replaced this pane's PTY (Restart / Resume). Its chunks count from 1 again, so
   * clear the terminal and attach to the new screen.
   */
  resetPty(surfaceId: string): void {
    const entry = this.entries.get(surfaceId);
    if (!entry) return; // not mounted: it attaches to the new PTY when it mounts
    entry.attachGen++;
    entry.terminal.reset();
    entry.attach = 'none';
    entry.replaySeq = 0;
    entry.pendingChunks = [];
    // Main started the new shell at 80x24; give it this terminal's size before it draws.
    if (entry.opened && entry.terminal.cols > 0 && entry.terminal.rows > 0) {
      entry.lastCols = entry.terminal.cols;
      entry.lastRows = entry.terminal.rows;
      window.unimux.ptyResize(surfaceId, entry.terminal.cols, entry.terminal.rows);
    }
    void this.attachToPty(entry);
  }

  attach(
    surface: TerminalSurface,
    containerEl: HTMLElement,
    settings: AppSettings,
    theme: ThemePalette,
    shouldFocus: boolean,
  ): void {
    const entry = this.getOrCreate(surface, settings, theme);
    if (entry.hostEl.parentElement !== containerEl) {
      containerEl.innerHTML = '';
      containerEl.appendChild(entry.hostEl);
    }

    if (!entry.opened) {
      entry.opened = true;
      entry.terminal.open(entry.hostEl);
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          entry.webglAddon = null;
        });
        entry.terminal.loadAddon(webgl);
        entry.webglAddon = webgl;
      } catch {
        // Canvas/DOM fallback works cleanly if WebGL is unavailable
      }
    }

    this.fit(surface.id);
    if (shouldFocus) {
      requestAnimationFrame(() => entry.terminal.focus());
    }
  }

  fit(surfaceId: string): void {
    const entry = this.entries.get(surfaceId);
    if (!entry || !entry.opened) return;
    if (!entry.hostEl.isConnected || entry.hostEl.clientWidth < 16 || entry.hostEl.clientHeight < 16) {
      return;
    }

    if (entry.resizeTimer !== null) {
      window.cancelAnimationFrame(entry.resizeTimer);
    }
    entry.resizeTimer = window.requestAnimationFrame(() => {
      entry.resizeTimer = null;
      if (entry.replaying) return; // writeReplay fits it once the replay is parsed
      try {
        entry.fitAddon.fit();
        entry.fitted = true;
        const cols = entry.terminal.cols;
        const rows = entry.terminal.rows;
        if (cols !== entry.lastCols || rows !== entry.lastRows) {
          entry.lastCols = cols;
          entry.lastRows = rows;
          window.unimux.ptyResize(surfaceId, cols, rows);
        }
      } catch {
        // Ignore transient fit errors during layout transitions
      }
    });
  }

  focus(surfaceId: string): void {
    const entry = this.entries.get(surfaceId);
    if (entry && entry.opened) {
      entry.terminal.focus();
    }
  }

  updateSettingsAndTheme(settings: AppSettings, theme: ThemePalette): void {
    this.currentSettings = settings;
    if (settings.shortcuts !== this.shortcutOverrides) {
      this.shortcutOverrides = settings.shortcuts;
      this.shortcutMap = buildShortcutMap(settings.shortcuts ?? {}, { broadcast: this.broadcastOn });
    }
    for (const entry of this.entries.values()) {
      entry.terminal.options.fontFamily = terminalFontFamily(settings);
      entry.terminal.options.fontSize = settings.fontSize;
      entry.terminal.options.lineHeight = settings.lineHeight;
      entry.terminal.options.cursorStyle = settings.cursorStyle;
      entry.terminal.options.cursorBlink = effectiveCursorBlink(settings, this.reducedMotion);
      entry.terminal.options.scrollback = settings.scrollback;
      entry.terminal.options.theme = theme.terminal;
      this.fit(entry.surfaceId);
    }
  }

  syncActiveSurfaces(validIds: Set<string>): void {
    for (const [id, entry] of this.entries.entries()) {
      if (!validIds.has(id)) {
        if (entry.resizeTimer !== null) window.cancelAnimationFrame(entry.resizeTimer);
        entry.webglAddon?.dispose();
        entry.terminal.dispose();
        entry.hostEl.remove();
        this.entries.delete(id);
      }
    }
  }

  find(surfaceId: string, query: string, direction: 'next' | 'prev', caseSensitive = false): boolean {
    const entry = this.entries.get(surfaceId);
    if (!entry || !query) return false;
    return direction === 'next'
      ? entry.searchAddon.findNext(query, { caseSensitive })
      : entry.searchAddon.findPrevious(query, { caseSensitive });
  }

  /**
   * E5: resolves once the surface's terminal is mounted, attached to its PTY and has parsed its
   * replay, so a jump right after selecting a tab never looks at an empty or partial buffer.
   * False after `timeoutMs`.
   */
  async whenReady(surfaceId: string, timeoutMs = 4000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const entry = this.entries.get(surfaceId);
      if (entry && entry.attach === 'done' && !entry.replaying) {
        await new Promise<void>((resolve) => entry.terminal.write('', resolve));
        return true;
      }
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /**
   * E5: select a search-everywhere match. The host gives the match's line counted from the
   * bottom and its exact text; the same logical lines are built here (bufferText.ts). New output
   * since the search pushes the line up, so lines above are tried first. False (nothing
   * selected) when no nearby line has that text: Clear Scrollback, or a shorter scrollback.
   */
  revealMatch(surfaceId: string, match: { lineFromEnd: number; col: number; matchText: string; lineText: string }): boolean {
    const entry = this.entries.get(surfaceId);
    if (!entry) return false;
    const term = entry.terminal;
    const buf = term.buffer.active;
    const lines = trimTrailingEmpty(logicalLines(buf, lastContentRow(buf, buf.baseY + buf.cursorY)));
    const expected = lines.length - 1 - match.lineFromEnd;
    const candidates = [expected];
    for (let d = 1; d <= REVEAL_SEARCH_UP; d++) {
      candidates.push(expected - d);
      if (d <= REVEAL_SEARCH_DOWN) candidates.push(expected + d);
    }
    for (const i of candidates) {
      const line = lines[i];
      if (!line || !line.text.startsWith(match.lineText)) continue;
      if (line.text.slice(match.col, match.col + match.matchText.length) !== match.matchText) continue;
      // The row the match starts on, and its column there.
      const row = [...line.rows].reverse().find((r) => r.start <= match.col) ?? line.rows[0];
      term.clearSelection();
      term.scrollToLine(Math.max(0, row.y - Math.floor(term.rows / 3)));
      term.select(match.col - row.start, row.y, match.matchText.length);
      return true;
    }
    return false;
  }

  clearSearch(surfaceId: string): void {
    const entry = this.entries.get(surfaceId);
    entry?.searchAddon.clearDecorations();
  }

  clearTerminal(surfaceId: string): void {
    const entry = this.entries.get(surfaceId);
    entry?.terminal.clear();
  }

  copySelection(surfaceId: string): void {
    const entry = this.entries.get(surfaceId);
    if (!entry) return;
    const sel = entry.terminal.getSelection();
    if (sel) {
      void navigator.clipboard.writeText(sel);
    }
  }

  /** Pastes text as typed (bracketed paste when the program asked for it), e.g. a dropped file's path. */
  pasteText(surfaceId: string, text: string): void {
    this.entries.get(surfaceId)?.terminal.paste(text);
  }

  async pasteFromClipboard(surfaceId: string): Promise<void> {
    const entry = this.entries.get(surfaceId);
    if (!entry) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        // terminal.paste() wraps the text in \e[200~ ... \e[201~ when the program enabled
        // bracketed paste mode and normalizes newlines; the result reaches the PTY via onData.
        // Writing raw text to the PTY would run each pasted line immediately.
        entry.terminal.paste(text);
      }
    } catch {
      // Clipboard read denied
    }
  }
}

export const terminalRegistry = new TerminalRegistry();
