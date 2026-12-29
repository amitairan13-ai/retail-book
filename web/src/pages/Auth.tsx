import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { post } from '../api';
import { useSession } from '../session';
import { Alert, Button, Field, useAction } from '../components/ui';
import { TaxModeChooser } from '../components/TaxMode';
import { LanguagePicker } from '../components/Language';

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const { refresh } = useSession();
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ mobile: '', password: '', businessName: '', ownerName: '', storeName: '', storeCode: '', gstin: '' });
  const [taxMode, setTaxMode] = useState<'incl' | 'excl'>('incl');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (mode === 'login') await post('/auth/login', { mobile: f.mobile.trim(), password: f.password });
      else await post('/auth/signup', { ...f, mobile: f.mobile.trim(), storeCode: f.storeCode.trim().toUpperCase(), gstin: f.gstin.trim().toUpperCase(), taxMode });
      await refresh();
    });
  };

  return (
    <div className="auth">
      <aside className="auth-hero" aria-hidden>
        <div className="brand auth-brand light">
          <img src="/icon.svg" alt="" width={40} height={40} />
          <span>Retail Book</span>
        </div>
        <h2>Billing, GST and stock for clothing shops</h2>
        <ul>
          <li>Fast barcode billing with GST worked out for you</li>
          <li>Stock across all your stores, always in sync</li>
          <li>Works on PC, tablet and phone</li>
        </ul>
      </aside>
      <form className="card auth-card" onSubmit={submit} noValidate>
        <div className="brand auth-brand">
          <img src="/icon.svg" alt="" width={40} height={40} />
          <span>Retail Book</span>
        </div>
        <LanguagePicker />
        <h1>{mode === 'login' ? 'Log in' : 'Start your shop'}</h1>
        {mode === 'signup' ? (
          <>
            <Field label="Business name" value={f.businessName} onChange={set('businessName')} required autoComplete="organization" />
            <Field label="Your name" value={f.ownerName} onChange={set('ownerName')} required autoComplete="name" />
          </>
        ) : null}
        <Field label="Mobile number" value={f.mobile} onChange={set('mobile')} inputMode="numeric" maxLength={10} required autoComplete="username" hint={mode === 'signup' ? '10 digits. You log in with this.' : undefined} />
        <Field label="Password" type="password" value={f.password} onChange={set('password')} required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} hint={mode === 'signup' ? 'At least 8 characters.' : undefined} />
        {mode === 'signup' ? (
          <>
            <Field label="First store name" value={f.storeName} onChange={set('storeName')} required hint="e.g. MG Road" />
            <Field label="Store code" value={f.storeCode} onChange={set('storeCode')} maxLength={4} required hint="2 to 4 letters or digits. Starts every bill number, e.g. MG01." />
            <Field label="GSTIN (optional)" value={f.gstin} onChange={set('gstin')} maxLength={15} hint="Leave blank if the store is not GST registered. Bills will then be bills of supply." />
            <div className="field">
              <span className="label-text">How should GST show on your bills? You can change it later in Settings.</span>
              <TaxModeChooser value={taxMode} onChange={setTaxMode} />
            </div>
          </>
        ) : null}
        <Alert>{error}</Alert>
        <Button type="submit" busy={busy} className="wide">
          {mode === 'login' ? 'Log in' : 'Create my shop'}
        </Button>
        <p className="muted center">
          {mode === 'login' ? (
            <>
              New here? <Link to="/signup">Create your shop</Link>
            </>
          ) : (
            <>
              Already registered? <Link to="/">Log in</Link>
            </>
          )}
        </p>
      </form>
    </div>
  );
}
