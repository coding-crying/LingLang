import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { registerServiceWorker } from './pwa/register';
import { UpdatePrompt } from './pwa/UpdatePrompt';
import './design-tokens.css';
import './polish.css';
import './identity.css';
import './styles/motion.css';
import './styles/overlays.css';
import './styles/voice.css';
import './styles/talk-ring.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    <UpdatePrompt />
  </React.StrictMode>,
);

registerServiceWorker();
