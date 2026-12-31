import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppIdContext } from '../ui/useSavedBook';
import { GlowApp } from './GlowApp';
import '../styles.css';
import './glow.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppIdContext.Provider value="things-that-glow">
      <GlowApp />
    </AppIdContext.Provider>
  </StrictMode>,
);
