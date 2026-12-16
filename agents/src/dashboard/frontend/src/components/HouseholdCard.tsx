import { Button, Card, Input, Label, TextField } from '@heroui/react';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

interface Member {
  id: string;
  username: string | null;
  role: 'owner' | 'member';
  can_login: boolean;
}

/**
 * Owner-only household management (LingLang Home): one-time invite links
 * and password resets. There is no email, so the owner hands links and
 * temporary passwords over in person.
 */
export default function HouseholdCard() {
  const [members, setMembers] = useState<Member[]>([]);
  const [signup, setSignup] = useState<string>('');
  const [invite, setInvite] = useState<string | null>(null);
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await apiFetch('/api/household');
    if (!r.ok) return;
    const body = await r.json();
    setMembers(body.members ?? []);
    setSignup(body.signup ?? '');
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const createInvite = async () => {
    setMessage(null);
    const r = await apiFetch('/api/household/invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttlHours: 72 }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok) setInvite(`${window.location.origin}${body.path}`);
    else setMessage(body.error ?? 'Could not create an invite');
  };

  const resetPassword = async () => {
    if (!resetFor) return;
    const r = await apiFetch(`/api/household/members/${encodeURIComponent(resetFor)}/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const body = await r.json().catch(() => ({}));
    setMessage(r.ok ? 'Password reset. Their other sessions were signed out.' : (body.error ?? 'Reset failed'));
    if (r.ok) {
      setResetFor(null);
      setPassword('');
    }
  };

  return (
    <Card variant="secondary" className="gap-2 p-4">
      <div className="text-sm font-semibold">Household</div>
      <p className="text-xs" style={{ color: 'var(--muted)' }}>
        Sign-up mode: <strong>{signup || '…'}</strong>. Invite links work once and expire after 3 days.
      </p>
      <ul className="text-xs flex flex-col gap-1">
        {members.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-2">
            <span>
              {m.username ?? m.id} {m.role === 'owner' ? '(owner)' : ''}
            </span>
            {m.can_login && (
              <Button size="sm" variant="ghost" onPress={() => setResetFor(m.id)}>
                Reset password
              </Button>
            )}
          </li>
        ))}
      </ul>
      {resetFor && (
        <div className="flex flex-col gap-2">
          <TextField className="w-full" value={password} onChange={setPassword}>
            <Label>New password for {resetFor}</Label>
            <Input type="password" autoComplete="new-password" />
          </TextField>
          <div className="flex gap-2">
            <Button variant="primary" isDisabled={!password} onPress={resetPassword}>Set password</Button>
            <Button variant="ghost" onPress={() => { setResetFor(null); setPassword(''); }}>Cancel</Button>
          </div>
        </div>
      )}
      {signup !== 'closed' && (
        <Button variant="secondary" onPress={createInvite}>Create invite link</Button>
      )}
      {invite && (
        <TextField className="w-full" value={invite} isReadOnly>
          <Label>Share this link with one person</Label>
          <Input />
        </TextField>
      )}
      {message && <p role="status" className="text-xs">{message}</p>}
    </Card>
  );
}
