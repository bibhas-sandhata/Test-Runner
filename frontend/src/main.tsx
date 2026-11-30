import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { RunProvider } from './contexts/RunContext';
import { NotificationProvider } from './contexts/NotificationContext';
import ErrorBoundary from './components/reusables/ErrorBoundary';
import { TooltipProvider } from './components/ui/tooltip';
import { AppToaster } from './components/reusables/Toast';
import './index.css';
import './i18n';
import App from './App.tsx';

window.addEventListener('vite:preloadError', (event) => {
  const reloadKey = `vite:preload-reload:${event.payload.message}`;

  try {
    if (sessionStorage.getItem(reloadKey)) return;
    sessionStorage.setItem(reloadKey, '1');
  } catch (error) {
    console.error('Could not recover from a stale frontend asset.', error);
    return;
  }

  event.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <TooltipProvider delay={300}>
          <NotificationProvider>
            <RunProvider>
              <App />
              <AppToaster />
            </RunProvider>
          </NotificationProvider>
        </TooltipProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>
);
