import { applyUpdate, useUpdateReady } from './register';
import './update-prompt.css';

/** Small "new version" bar. Shown only after a new service worker took over a
 *  page that was already open; tapping reloads onto the new build. */
export function UpdatePrompt() {
  const ready = useUpdateReady();
  if (!ready) return null;
  return (
    <div className="update-prompt" role="status" aria-live="polite">
      <span>New version available</span>
      <button type="button" onClick={applyUpdate}>
        Reload
      </button>
    </div>
  );
}
