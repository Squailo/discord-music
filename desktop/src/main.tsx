import '@fontsource-variable/nunito';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './style.css';

// This is an app window, not a web page: no browser context menu outside text fields.
addEventListener('contextmenu', (e) => { if (!(e.target as HTMLElement).closest('input, .log')) e.preventDefault(); });
createRoot(document.getElementById('root')!).render(<App />);
