import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { initTheme } from '../theme.js';
import { OptionsApp } from '../pages/OptionsApp.jsx';

initTheme();
createRoot(document.getElementById('root')).render(<OptionsApp />);
