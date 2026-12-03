import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { PanelErrorBoundary } from './components/PanelErrorBoundary';
import { installWindowErrorReporting } from './services/errorReport';
// Bundled so the JetBrains Mono typography option (B1) always has its font, offline.
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import './global.css';

installWindowErrorReporting();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Last resort: every panel has its own boundary, so this only catches the frame itself. */}
    <PanelErrorBoundary name="Unimux" style={{ width: '100%', height: '100%' }}>
      <App />
    </PanelErrorBoundary>
  </React.StrictMode>,
);
