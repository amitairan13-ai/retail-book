import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api';
import { Alert, Button, Field, useAction } from '../components/ui';
import { apost } from './adminApi';

function Frame({ title, children, onSubmit }: { title: string; children: React.ReactNode; onSubmit: (e: FormEvent) => void }) {
  return (
    <div className="admin-auth">
      <form className="card auth-card" onSubmit={onSubmit} noValidate>
        <div className="brand auth-brand">
          <img src="/icon.svg" alt="" width={36} height={36} />
          <span>Retail Book</span>
          <span className="admin-tag">Admin</span>
        </div>
        <h1>{title}</h1>
        {children}
      </form>
    </div>
  );
}

export function AdminLogin({ onDone, setupOpen }: { onDone: () => Promise<void>; setupOpen: boolean }) {
  const { busy, error, setError, run } = useAction();
  const [f, setF] = useState({ mobile: '', password: '', code: '' });
  // Shown only for an account that has the authenticator app turned on.
  const [needCode, setNeedCode] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try {
        await apost('/login', { mobile: f.mobile.trim(), password: f.password, code: f.code.replace(/\s/g, '') });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'code_required') {
          setNeedCode(true);
          setError(null);
          return;
        }
        throw err;
      }
      await onDone();
    });
  };
  return (
    <Frame title="Admin log in" onSubmit={submit}>
      <p className="muted small">For the Retail Book team only. Shop owners log in at the main page.</p>
      <Field label="Mobile number" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} inputMode="numeric" maxLength={10} autoComplete="username" required />
      <Field label="Password" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" required />
      {needCode ? (
        <Field
          label="6-digit code"
          value={f.code}
          onChange={(e) => setF({ ...f, code: e.target.value })}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          hint="From your authenticator app."
          autoFocus
          required
        />
      ) : null}
      <Alert>{error}</Alert>
      <Button type="submit" busy={busy} className="wide">
        Log in
      </Button>
      {setupOpen ? (
        <p className="muted center small">
          First time? <Link to="/admin/setup">Create the admin account</Link>
        </p>
      ) : null}
    </Frame>
  );
}

export function AdminSetup({ onDone }: { onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ setupKey: '', name: '', mobile: '', password: '', password2: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (f.password !== f.password2) throw new Error('The two passwords do not match.');
      await apost('/setup', { setupKey: f.setupKey.trim(), name: f.name.trim(), mobile: f.mobile.trim(), password: f.password });
      await onDone();
    });
  };
  return (
    <Frame title="Create admin account" onSubmit={submit}>
      <p className="muted small">This works once. After your account exists, this page closes for good.</p>
      <Field label="Setup key" type="password" value={f.setupKey} onChange={set('setupKey')} hint="The key you were given for first-time setup." required />
      <Field label="Your name" value={f.name} onChange={set('name')} autoComplete="name" required />
      <Field label="Mobile number" value={f.mobile} onChange={set('mobile')} inputMode="numeric" maxLength={10} autoComplete="username" hint="You log in with this." required />
      <Field label="Password" type="password" value={f.password} onChange={set('password')} autoComplete="new-password" hint="At least 12 characters." required />
      <Field label="Password again" type="password" value={f.password2} onChange={set('password2')} autoComplete="new-password" required />
      <Alert>{error}</Alert>
      <Button type="submit" busy={busy} className="wide">
        Create admin account
      </Button>
    </Frame>
  );
}
