import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const root = ReactDOM.createRoot(document.getElementById('root'));

// Shared server-state cache. Firestore onSnapshot subscriptions remain real-time;
// Query caches one-shot reads and aggregate requests between route visits.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000,
      gcTime: 5 * 60 * 1000,
      retry: 1,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true
    }
  }
});

// Service worker registration disabled to prevent ERR_CACHE_MISS on client-side
// routes (e.g. /articles). The Express server handles all SPA routing via its
// catch-all route that serves build/index.html.
if (false && 'serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        registration.update().catch(() => {});
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              worker.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
      })
      .catch((error) => {
        console.warn('MediDocs service worker registration failed:', error);
      });
  });
}

window.addEventListener('error', (event) => {
  console.error('Global error caught:', event.error);
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  if (reason && typeof reason === 'object') {
    const message = reason.message || reason.code || '';
    if (message.includes('securetoken.googleapis.com') ||
        message.includes('Cloud Firestore backend') ||
        message.includes('client is offline') ||
        message.includes('ERR_CONNECTION_CLOSED')) {
      console.warn('Firebase connectivity issue detected. The app will continue in offline mode.');
      return;
    }
  }
  console.error('Unhandled promise rejection caught:', reason);
});

root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
