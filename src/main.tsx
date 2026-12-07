import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { router } from './router.js';
import './index.css';
// Imported for its side effect: the install prompt fires once at startup.
import './lib/install.js';
// Imported for its side effect: keeps an installed app on the latest build.
import './lib/appUpdate.js';
import { resumeAdConsent } from './lib/adConsent.js';

// A returning visitor who already accepted the ad-consent banner keeps
// being tracked without seeing it again; one who hasn't answered yet (or
// declined) loads nothing — see AdConsentBanner.tsx.
resumeAdConsent();

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found');

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
