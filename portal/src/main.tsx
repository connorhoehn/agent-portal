import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import '@connorhoehn/ui-components/styles.css';
import { DensityProvider, ToastProvider } from '@connorhoehn/ui-components/shared';
import { App } from './App';
import { SessionProvider } from './lib/auth';
import { initTheme } from './lib/preferences';
import { guestTitle, isGuestPath } from './pages/join/guestPath';
import { isSharedRecordingPath, sharedRecordingTitle } from './pages/shared/sharedRecordingPath';
import './app.css';
import './animations.css';

// Day/night before first paint — a saved dark pref flashing light is a bug.
initTheme();

// The candidate's page (/join, row I2.1) is not part of the app: the person opening it is not a user. It mounts
// in place of the session provider and the app, so no session read, sign-in redirect, realtime socket or staff
// data hook runs for a guest (pages/JoinPage.tsx).
// /join/ with a trailing slash is the same page, and its tab never says the staff portal's name (C-30, CM-65).
const JoinPage = lazy(() => import('./pages/JoinPage'));
const guest = isGuestPath(window.location.pathname);
if (guest) document.title = guestTitle(null);
// A shared recording's page (/shared/recording#<token>, row S-12) is the same kind of door: someone outside opens
// one recording with no account, so nothing of the app mounts (pages/shared/SharedRecordingPage.tsx).
const SharedRecordingPage = lazy(() => import('./pages/shared/SharedRecordingPage'));
const sharedRecording = isSharedRecordingPath(window.location.pathname);
if (sharedRecording) document.title = sharedRecordingTitle(null);

createRoot(document.getElementById('root')!).render(
  <DensityProvider density="compact">
    <ToastProvider>
      {guest ? (
        <Suspense fallback={null}><JoinPage /></Suspense>
      ) : sharedRecording ? (
        <Suspense fallback={null}><SharedRecordingPage /></Suspense>
      ) : (
      <BrowserRouter>
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
      )}
    </ToastProvider>
  </DensityProvider>
);
