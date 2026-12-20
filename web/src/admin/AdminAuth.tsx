import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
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
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ email: '', password: '', code: '' });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apost('/login', { email: f.email.trim(), password: f.password, code: f.code.replace(/\s/g, '') });
      await onDone();
    });
  };
  return (
    <Frame title="Admin log in" onSubmit={submit}>
      <p className="muted small">For the Retail Book team only. Shop owners log in at the main page.</p>
      <Field label="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="username" required />
      <Field label="Password" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" required />
      <Field
        label="6-digit code"
        value={f.code}
        onChange={(e) => setF({ ...f, code: e.target.value })}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        hint="From your authenticator app (Google Authenticator or similar)."
        required
      />
      <Alert>{error}</Alert>
      <Button type="submit" busy={busy} className="wide">
        Log in
      </Button>
      {setupOpen ? (
        <p className="muted center small">
          First time? <Link to="/admin/setup">Set up the admin account</Link>
        </p>
      ) : null}
    </Frame>
  );
}

export function AdminSetup({ onDone }: { onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ setupKey: '', email: '', name: '', password: '', password2: '', code: '' });
  const [totp, setTotp] = useState<{ secret: string; qr: string } | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await apost<{ secret: string; qr: string }>('/setup/start', { setupKey: f.setupKey.trim(), email: f.email.trim() });
      setTotp(r);
    });
  };
  const finish = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (f.password !== f.password2) throw new Error('The two passwords do not match.');
      await apost('/setup/finish', {
        setupKey: f.setupKey.trim(),
        email: f.email.trim(),
        name: f.name.trim(),
        password: f.password,
        secret: totp!.secret,
        code: f.code.replace(/\s/g, ''),
      });
      await onDone();
    });
  };

  if (!totp) {
    return (
      <Frame title="Set up admin account" onSubmit={start}>
        <p className="muted small">This works once. After your account exists, this page closes for good.</p>
        <Field label="Setup key" type="password" value={f.setupKey} onChange={set('setupKey')} hint="The ADMIN_SETUP_KEY value set on the server." required />
        <Field label="Your email" type="email" value={f.email} onChange={set('email')} autoComplete="username" required />
        <Alert>{error}</Alert>
        <Button type="submit" busy={busy} className="wide">
          Next
        </Button>
      </Frame>
    );
  }
  return (
    <Frame title="Secure your account" onSubmit={finish}>
      <ol className="small setup-steps">
        <li>Open Google Authenticator (or Microsoft Authenticator, Authy) on your phone.</li>
        <li>Tap + and scan this code.</li>
      </ol>
      <div className="center">
        <img src={totp.qr} alt="QR code for your authenticator app" width={200} height={200} />
      </div>
      <p className="small muted center">
        Can't scan? Enter this key: <span className="mono break">{totp.secret}</span>
      </p>
      <Field label="Your name" value={f.name} onChange={set('name')} autoComplete="name" required />
      <Field label="Password" type="password" value={f.password} onChange={set('password')} autoComplete="new-password" hint="At least 12 characters." required />
      <Field label="Password again" type="password" value={f.password2} onChange={set('password2')} autoComplete="new-password" required />
      <Field label="6-digit code from the app" value={f.code} onChange={set('code')} inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
      <Alert>{error}</Alert>
      <Button type="submit" busy={busy} className="wide">
        Create admin account
      </Button>
    </Frame>
  );
}
