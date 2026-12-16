import { Button, Card, Input, Label, TextField } from '@heroui/react';
import { useState } from 'react';
import { apiFetch } from '../lib/api';
import { requestAccountDeletion } from '../lib/delete-account';

/**
 * Permanent self-serve deletion. Re-asks for the password (a stolen session
 * cookie must not be enough) and spells out what goes. The server removes the
 * account, its history, uploads and usage data; there is no undo.
 */
export function DeleteAccountCard({ onDeleted }: { onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const out = await requestAccountDeletion(password, apiFetch);
    setBusy(false);
    if (out.ok) onDeleted();
    else setError(out.message);
  };

  return (
    <Card variant="secondary" className="gap-2 p-4">
      <div className="text-sm font-semibold">Delete my account</div>
      <p className="text-xs" style={{ color: 'var(--muted)' }}>
        Permanently removes your account, transcripts, vocabulary and progress, uploaded materials,
        and the usage data linked to you. This cannot be undone.
      </p>
      {!open ? (
        <Button variant="danger-soft" onPress={() => setOpen(true)}>Delete account…</Button>
      ) : (
        <>
          <TextField className="w-full" value={password} onChange={setPassword}>
            <Label>Enter your password to confirm</Label>
            <Input type="password" autoComplete="current-password" />
          </TextField>
          {error && <p role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
          <div className="flex gap-2">
            <Button variant="danger" isDisabled={busy || !password} onPress={submit}>
              {busy ? 'Deleting…' : 'Permanently delete'}
            </Button>
            <Button variant="ghost" isDisabled={busy} onPress={() => { setOpen(false); setPassword(''); setError(null); }}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
