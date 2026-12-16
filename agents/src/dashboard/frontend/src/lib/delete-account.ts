export type DeleteAccountOutcome = { ok: true } | { ok: false; message: string };

/** Sends the delete request; the server re-checks the password and erases everything. */
export async function requestAccountDeletion(
  password: string,
  fetchFn: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<DeleteAccountOutcome> {
  if (!password) return { ok: false, message: 'Enter your password to delete your account.' };
  try {
    const response = await fetchFn('/api/account', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    return { ok: false, message: typeof body.error === 'string' ? body.error : 'Could not delete your account. Please try again.' };
  } catch {
    return { ok: false, message: 'Could not reach the server. Nothing was deleted.' };
  }
}
