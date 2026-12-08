import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { initTheme } from '../theme.js';
import { OnboardingApp } from '../pages/OnboardingApp.jsx';

initTheme();
createRoot(document.getElementById('root')).render(<OnboardingApp />);
