import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { initTheme } from '../theme.js';
import { PopupApp } from '../pages/PopupApp.jsx';

initTheme();
createRoot(document.getElementById('root')).render(<PopupApp />);
