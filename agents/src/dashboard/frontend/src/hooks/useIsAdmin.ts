import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

// Household owner flag from /api/me (server: users.role === 'owner').
// One shared request per page load; replaces hardcoded `userId === 'will'`.
let pending: Promise<boolean> | null = null;
function loadIsAdmin(): Promise<boolean> {
  pending ??= apiFetch('/api/me')
    .then((r) => (r.ok ? r.json() : null))
    .then((body) => body?.user?.isAdmin === true)
    .catch(() => {
      pending = null;
      return false;
    });
  return pending;
}

export function useIsAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let live = true;
    void loadIsAdmin().then((v) => live && setIsAdmin(v));
    return () => {
      live = false;
    };
  }, []);
  return isAdmin;
}
