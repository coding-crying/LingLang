import { Button, FieldError, Input, Label, TextField, Typography } from '@heroui/react';
import { AudioLines } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
// ─── Inline import to avoid circular deps ───
import AppShell from './components/AppShell';
import LanguageChoices from './components/LanguageChoices';
import { apiFetch } from './lib/api';
import { localeFor } from './lib/ui-locale';
import { RetentionAckField, useRetentionNotice } from './components/RetentionNotice';

/**
 * The marketing site sends visitors here after an anonymous voice demo as
 * `?claim=demo-<uuid>` — the id of the throwaway users row their demo
 * session wrote to. Signing up with one present claims that row instead of
 * creating a fresh one, so the vocabulary and transcript from the demo
 * survive into the real account.
 */
function pendingClaimId(): string | null {
  const id = new URLSearchParams(window.location.search).get('claim');
  return id && id.startsWith('demo-') ? id : null;
}

function clearClaimParam() {
  const url = new URL(window.location.href);
  url.searchParams.delete('claim');
  window.history.replaceState({}, '', url.toString());
}

/** One-time household invite (`/login?invite=<token>`, LingLang Home). */
function inviteToken(): string | null {
  const token = new URLSearchParams(window.location.search).get('invite');
  return token && /^[A-Za-z0-9_-]{16,128}$/.test(token) ? token : null;
}

interface AuthState { needsSetup: boolean; signup: 'open' | 'invite' | 'closed'; minPasswordLength: number }

/** Public sign-in capabilities: first-run setup, signup policy, password rule. */
function useAuthState(): AuthState | null {
  const [state, setState] = useState<AuthState | null>(null);
  useEffect(() => {
    apiFetch('/api/auth/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => setState(body ?? { needsSetup: false, signup: 'open', minPasswordLength: 4 }))
      .catch(() => setState({ needsSetup: false, signup: 'open', minPasswordLength: 4 }));
  }, []);
  return state;
}

/** Check if we're authenticated by hitting a protected endpoint. */
function useAuth() {
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    // 2026-07-16: was checking /api/stats, which has no requireAuth gate at
    // all (always 200) — authed was always resolving true regardless of
    // actual session state, so the login screen never really gated
    // anything. /api/me is requireAuth-protected (401 when logged out).
    apiFetch('/api/me')
      .then((r) => setAuthed(r.ok))
      .catch(() => setAuthed(false));
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const res = await apiFetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) {
      setAuthed(true);
      return null;
    }
    const err = await res.json();
    return err.error || 'Login failed';
  }, []);

  // 2026-07-16: self-serve signup — POST /api/signup creates the account
  // AND logs it straight in (same session cookie /api/login sets), so this
  // just needs to flip `authed` on success like login does.
  //
  // 2026-07-25: when the visitor arrives from the marketing site's voice
  // demo (?claim=demo-<uuid>), sign-up goes to /api/demo/claim instead,
  // which attaches the credentials to the demo's EXISTING users row rather
  // than inserting a new one — that's what keeps the vocabulary and
  // session history they just built in the demo. Same session cookie, so
  // success still just flips `authed`.
  const signup = useCallback(
    async (username: string, email: string, password: string, nativeLanguage: string, targetLanguage: string, retention?: { version: string } | null, setup = false) => {
      // `retention` is set only when the deployment shows the notice and the box was ticked.
      const retentionFields = retention ? { retentionAck: true, retentionVersion: retention.version } : {};
      const claimId = pendingClaimId();
      const invite = inviteToken();
      const res = setup
        ? await apiFetch('/api/setup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password, nativeLanguage, targetLanguage }),
          })
        : claimId
        ? await apiFetch('/api/demo/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              demoUserId: claimId,
              username,
              email,
              password,
              ...retentionFields,
            }),
          })
        : await apiFetch('/api/signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password, nativeLanguage, targetLanguage, ...retentionFields, ...(invite ? { invite } : {}) }),
          });
      if (res.ok) {
        // Drop the claim param so a refresh can't re-attempt a claim that
        // has already succeeded (it would 409 and read as a broken signup).
        if (claimId) clearClaimParam();
        setAuthed(true);
        return null;
      }
      const err = await res.json().catch(() => ({}));
      return err.error || 'Sign up failed';
    },
    [],
  );

  const logout = useCallback(async () => {
    await apiFetch('/api/logout', { method: 'POST' });
    setAuthed(false);
  }, []);

  return { authed, login, signup, logout };
}

function LoginScreen({
  onLogin,
  onSwitchToSignup,
  canSignup = true,
}: {
  onLogin: (username: string, password: string) => Promise<string | null>;
  onSwitchToSignup: () => void;
  canSignup?: boolean;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErr(null);
    setSubmitting(true);
    const formData = new FormData(e.currentTarget);
    const username = String(formData.get('username') || '').trim();
    const password = String(formData.get('password') || '');
    try {
      const error = await onLogin(username, password);
      if (error) setErr(error);
    } catch {
      setErr('Could not connect. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="auth-brand">
          <AudioLines size={24} aria-hidden="true" />
          <span>LingLang</span>
        </div>
        <Typography.Heading level={1}>Welcome back</Typography.Heading>
        <Typography.Paragraph style={{ color: 'var(--muted)' }}>
          Pick up where you left off.
        </Typography.Paragraph>

        <form onSubmit={submit} className="flex flex-col gap-4 mt-4">
          <TextField isRequired name="username" autoFocus>
            <Label>Username</Label>
            <Input placeholder="Enter your username" autoCapitalize="off" autoCorrect="off" />
            <FieldError />
          </TextField>

          <TextField isRequired name="password" type="password">
            <Label>Password</Label>
            <Input placeholder="••••••••" />
            <FieldError />
          </TextField>

          {err && <div className="login-err">{err}</div>}

          <Button type="submit" variant="primary" isPending={submitting} fullWidth>
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>
          {canSignup ? (
            <Button type="button" variant="ghost" onPress={onSwitchToSignup} fullWidth>
              Create an account
            </Button>
          ) : (
            <Typography.Paragraph style={{ color: 'var(--muted)' }}>
              New here? Ask the household owner for an invite link.
            </Typography.Paragraph>
          )}
        </form>
      </div>
    </div>
  );
}

function SignupScreen({ onSignup, onSwitchToLogin, claiming = false, setup = false, emailRequired = true, minPasswordLength = 4 }: {
  onSignup: (username: string, email: string, password: string, nativeLanguage: string, targetLanguage: string, retention?: { version: string } | null, setup?: boolean) => Promise<string | null>;
  onSwitchToLogin: () => void;
  claiming?: boolean;
  /** First-run: creates the household owner via /api/setup. */
  setup?: boolean;
  emailRequired?: boolean;
  minPasswordLength?: number;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ready, setReady] = useState(claiming);
  const [native, setNative] = useState('');
  const retention = useRetentionNotice();
  const retentionOn = retention?.enabled === true ? retention : null;
  const locale = localeFor(native);
  const t = locale.messages;
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ready || submitting || !retention) return;
    setErr(null);
    const data = new FormData(e.currentTarget);
    const password = String(data.get('password') || '');
    if (password !== String(data.get('confirmPassword') || '')) { setErr(t.mismatch); return; }
    setSubmitting(true);
    try {
      const error = await onSignup(String(data.get('username') || '').trim(), String(data.get('email') || '').trim(), password, String(data.get('nativeLanguage') || ''), String(data.get('targetLanguage') || ''), retentionOn && data.get('retentionAck') ? { version: retentionOn.version } : null, setup);
      if (error) setErr(error);
    } catch { setErr(t.connectionError); }
    finally { setSubmitting(false); }
  };
  const account = <div className="flex flex-col gap-4 mt-4">
    <TextField isRequired name="username" isDisabled={submitting}><Label>{t.username}</Label><Input autoComplete="username" autoCapitalize="off" autoCorrect="off" /><FieldError /></TextField>
    <TextField isRequired={emailRequired} name="email" type="email" isDisabled={submitting} validate={value => (!emailRequired && !value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? null : 'Enter a valid email address'}><Label>{t.email}</Label><Input autoComplete="email" autoCapitalize="off" autoCorrect="off" /><FieldError /></TextField>
    <TextField isRequired name="password" type="password" minLength={minPasswordLength} isDisabled={submitting}><Label>{t.password}</Label><Input autoComplete="new-password" /><FieldError /></TextField>
    <TextField isRequired name="confirmPassword" type="password" isDisabled={submitting}><Label>{t.confirmPassword}</Label><Input autoComplete="new-password" /><FieldError /></TextField>
    {retentionOn && <RetentionAckField notice={retentionOn} disabled={submitting} />}
    {err && <div className="login-err" role="alert">{err}</div>}
    <Button type="submit" variant="primary" isPending={submitting} isDisabled={!ready || !retention || submitting} fullWidth>{submitting ? t.creating : t.create}</Button>
  </div>;
  return <div className="login-wrap" lang={locale.code} dir={locale.dir}><div className="login-card">
    <div className="auth-brand"><AudioLines size={24} aria-hidden="true" /><span>LingLang</span></div>
    {setup && <><Typography.Heading level={1}>Set up LingLang Home</Typography.Heading><Typography.Paragraph>Create the owner account. The owner can invite the rest of the household.</Typography.Paragraph></>}
    {claiming && <><Typography.Heading level={1}>Keep your conversation</Typography.Heading><Typography.Paragraph>Create your account to keep the conversation, languages and vocabulary from your demo.</Typography.Paragraph></>}
    <form onSubmit={submit} className="flex flex-col gap-4 mt-4">
      {claiming ? account : <LanguageChoices disabled={submitting} onReadyChange={setReady} onNativeChange={setNative}>{account}</LanguageChoices>}
      {!setup && <Button type="button" variant="ghost" isDisabled={submitting} onPress={onSwitchToLogin} fullWidth>{t.signIn}</Button>}
    </form>
  </div></div>;
}

export default function App() {
  const { authed, login, signup, logout } = useAuth();
  // Arriving from the demo means they've already decided to sign up —
  // landing them on the login form would be a dead end.
  const [claiming] = useState(() => pendingClaimId() !== null);
  const [screen, setScreen] = useState<'login' | 'signup'>(claiming || inviteToken() ? 'signup' : 'login');
  const authState = useAuthState();

  if (authed === null || (!authed && authState === null)) {
    return <div className="loading-wrap">Loading…</div>;
  }

  if (!authed) {
    const policy = authState?.signup ?? 'open';
    const canSignup = policy === 'open' || (policy === 'invite' && inviteToken() !== null);
    const minPasswordLength = authState?.minPasswordLength ?? 4;
    if (authState?.needsSetup) {
      return <SignupScreen onSignup={signup} onSwitchToLogin={() => {}} setup emailRequired={false} minPasswordLength={minPasswordLength} />;
    }
    return screen === 'login' || !canSignup ? (
      <LoginScreen onLogin={login} onSwitchToSignup={() => setScreen('signup')} canSignup={canSignup} />
    ) : (
      <SignupScreen
        onSignup={signup}
        onSwitchToLogin={() => setScreen('login')}
        claiming={claiming}
        emailRequired={policy === 'open'}
        minPasswordLength={minPasswordLength}
      />
    );
  }

  return <AppShell onLogout={logout} />;
}
