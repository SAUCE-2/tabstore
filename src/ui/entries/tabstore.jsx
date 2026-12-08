import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { initTheme } from '../theme.js';
import { TabStoreApp } from '../pages/TabStoreApp.jsx';

initTheme();
createRoot(document.getElementById('root')).render(<TabStoreApp />);
