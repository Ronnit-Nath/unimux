import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
// Bundled so the JetBrains Mono typography option (B1) always has its font, offline.
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import './global.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
