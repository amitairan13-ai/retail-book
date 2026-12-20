import { useState, type FormEvent } from 'react';
import { post } from '../api';
import { useSession } from '../session';
import { Alert, Button, Field, useAction } from '../components/ui';

/** Shown after support reset this person's password: they must pick their own before using the app. */
export function ForcePasswordChange() {
  const { refresh, logout } = useSession();
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', newPassword2: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (f.newPassword !== f.newPassword2) throw new Error('The two new passwords do not match.');
      await post('/auth/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword });
      await refresh();
    });
  };
  return (
    <div className="admin-auth">
      <form className="card auth-card" onSubmit={submit} noValidate>
        <h1>Choose a new password</h1>
        <p className="muted">Your password was reset. Pick your own password to continue.</p>
        <Field label="Temporary password" type="password" value={f.currentPassword} onChange={set('currentPassword')} autoComplete="current-password" required />
        <Field label="New password" type="password" value={f.newPassword} onChange={set('newPassword')} autoComplete="new-password" hint="At least 8 characters." required />
        <Field label="New password again" type="password" value={f.newPassword2} onChange={set('newPassword2')} autoComplete="new-password" required />
        <Alert>{error}</Alert>
        <Button type="submit" busy={busy} className="wide">
          Save and continue
        </Button>
        <p className="center">
          <button type="button" className="link" onClick={() => void logout()}>
            Log out
          </button>
        </p>
      </form>
    </div>
  );
}
