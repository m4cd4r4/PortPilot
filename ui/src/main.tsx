import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createHost } from './host';
import { applyTheme, loadTheme } from './components/Settings';
import { applyPrefs } from './prefs';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';

applyPrefs();
// The web portal has no native window controls to clear (styles.css :root[data-host='web']).
if ((window as any).portpilot?.host === 'web') document.documentElement.dataset.host = 'web';
applyTheme(loadTheme() === 'system' ? null : loadTheme());

createRoot(document.getElementById('root')!).render(<App host={createHost()} />);
