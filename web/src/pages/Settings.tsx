import { useState } from 'react';
import { TaxModeChooser } from '../components/TaxMode';
import { LanguagePicker } from '../components/Language';
import { get, patch, post, qs } from '../api';
import { useSession, type Store } from '../session';
import { Alert, Button, Field, Loading, Modal, PageHead, Select, useAction, useLoad } from '../components/ui';
import { roleName } from '../format';

export function SettingsPage() {
  const { isOwner } = useSession();
  return (
    <div>
      <PageHead title="Settings" />
      <div className="card">
        <h2>Language</h2>
        <p className="muted">Changes the words on this device only. Printed bills stay in English.</p>
        <LanguagePicker />
      </div>
      {isOwner ? (
        <>
          <StoresCard />
          <UsersCard />
          <BusinessCard />
          <BillNumberCard />
          <BackupCard />
          <DemoCard />
        </>
      ) : null}
      <PasswordCard />
    </div>
  );
}

function StoresCard() {
  const { stores, refresh } = useSession();
  const [editing, setEditing] = useState<Store | 'new' | null>(null);
  return (
    <div className="card">
      <div className="card-head">
        <h2>Stores</h2>
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Add store
        </Button>
      </div>
      <table>
        <tbody>
          {stores.map((s) => (
            <tr key={s.id} className={s.active ? '' : 'inactive'}>
              <td>
                <strong>{s.code}</strong> · {s.name}
                <div className="muted small">{[s.address, s.phone, s.gstin ? `GSTIN ${s.gstin}` : 'Not GST registered'].filter(Boolean).join(' · ')}</div>
              </td>
              <td>{s.active ? 'Open' : 'Closed'}</td>
              <td>
                <button className="link" onClick={() => setEditing(s)}>
                  Edit
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing ? (
        <StoreModal
          store={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function StoreModal({ store, onClose, onSaved }: { store: Store | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: store?.code ?? '', name: store?.name ?? '', address: store?.address ?? '', phone: store?.phone ?? '', gstin: store?.gstin ?? '', active: store?.active ?? true });
  const { busy, error, run } = useAction();
  return (
    <Modal title={store ? `Edit ${store.name}` : 'Add store'} onClose={onClose}>
      {!store ? <Field label="Store code" maxLength={4} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} hint="2 to 4 letters or digits. Starts every bill number and cannot change later." /> : null}
      <Field label="Store name" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <Field label="Address (printed on bills)" value={f.address} maxLength={300} onChange={(e) => setF({ ...f, address: e.target.value })} />
      <Field label="Phone (printed on bills)" value={f.phone} maxLength={20} onChange={(e) => setF({ ...f, phone: e.target.value })} />
      <Field label="GSTIN" value={f.gstin} maxLength={15} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} hint="Blank means bills of supply with no GST." />
      {store ? (
        <label className="check">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Store is open
        </label>
      ) : null}
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          onClick={() =>
            void run(async () => {
              if (store) await patch(`/stores/${store.id}`, { name: f.name, address: f.address, phone: f.phone, gstin: f.gstin, active: f.active });
              else await post('/stores', { code: f.code, name: f.name, address: f.address, phone: f.phone, gstin: f.gstin });
              onSaved();
            })
          }
        >
          Save
        </Button>
      </div>
    </Modal>
  );
}

function UsersCard() {
  const { stores, me } = useSession();
  const { data, error, loading, reload } = useLoad(() => get('/users'), []);
  const [editing, setEditing] = useState<any | 'new' | null>(null);
  return (
    <div className="card">
      <div className="card-head">
        <h2>Staff</h2>
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Add staff
        </Button>
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? <Loading /> : null}
      {data ? (
        <table>
          <tbody>
            {data.users.map((u: any) => (
              <tr key={u.id} className={u.active ? '' : 'inactive'}>
                <td>
                  {u.name} {u.id === me?.user.id ? <span className="muted">(you)</span> : null}
                  <div className="muted small">{u.mobile}</div>
                </td>
                <td>
                  {roleName[u.role]}
                  {u.storeId ? <div className="muted small">{stores.find((s) => s.id === u.storeId)?.name}</div> : null}
                </td>
                <td>{u.active ? 'Active' : 'Switched off'}</td>
                <td>
                  {u.id !== me?.user.id ? (
                    <button className="link" onClick={() => setEditing(u)}>
                      Edit
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p className="muted small">Cashiers can bill and look up items. Store managers can also receive goods, move stock, take returns and see their store's reports. Owners see everything.</p>
      {editing ? (
        <UserModal
          user={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}

function UserModal({ user, onClose, onSaved }: { user: any | null; onClose: () => void; onSaved: () => void }) {
  const { stores } = useSession();
  const active = stores.filter((s) => s.active);
  const [f, setF] = useState({ name: user?.name ?? '', mobile: user?.mobile ?? '', password: '', role: user?.role ?? 'cashier', storeId: user?.storeId ?? active[0]?.id ?? '', active: user?.active ?? true });
  const { busy, error, run } = useAction();
  return (
    <Modal title={user ? `Edit ${user.name}` : 'Add staff'} onClose={onClose}>
      <Field label="Name" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} />
      {!user ? <Field label="Mobile (used to log in)" inputMode="numeric" maxLength={10} value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value.replace(/\D/g, '') })} /> : null}
      <Field label={user ? 'New password (leave blank to keep)' : 'Password'} type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} hint="At least 8 characters." />
      <Select label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
        <option value="cashier">Cashier</option>
        <option value="manager">Store manager</option>
        <option value="owner">Owner (all stores)</option>
      </Select>
      {f.role !== 'owner' ? (
        <Select label="Works at" value={f.storeId} onChange={(e) => setF({ ...f, storeId: e.target.value })}>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.code} · {s.name}
            </option>
          ))}
        </Select>
      ) : null}
      {user ? (
        <label className="check">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Can log in
        </label>
      ) : null}
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          onClick={() =>
            void run(async () => {
              const storeId = f.role === 'owner' ? undefined : f.storeId;
              if (user) await patch(`/users/${user.id}`, { name: f.name, role: f.role, storeId: storeId ?? null, active: f.active, ...(f.password ? { password: f.password } : {}) });
              else await post('/users', { name: f.name, mobile: f.mobile, password: f.password, role: f.role, storeId });
              onSaved();
            })
          }
        >
          Save
        </Button>
      </div>
    </Modal>
  );
}

function BusinessCard() {
  const { me, refresh } = useSession();
  const { busy, error, run } = useAction();
  const [name, setName] = useState(me?.org.name ?? '');
  const [neg, setNeg] = useState(me?.org.allowNegativeStock ?? false);
  const [terms, setTerms] = useState(me?.org.billTerms ?? '');
  const [taxMode, setTaxMode] = useState<'incl' | 'excl'>(me?.org.taxMode === 'excl' ? 'excl' : 'incl');
  const [billHeader, setBillHeader] = useState(me?.org.billHeader ?? '');
  const [pan, setPan] = useState(me?.org.pan ?? '');
  const [bankDetails, setBankDetails] = useState(me?.org.bankDetails ?? '');
  const [bankName, setBankName] = useState(me?.org.bankName ?? '');
  const [bankAccount, setBankAccount] = useState(me?.org.bankAccount ?? '');
  const [bankIfsc, setBankIfsc] = useState(me?.org.bankIfsc ?? '');
  const [creditDays, setCreditDays] = useState(String(me?.org.creditDays ?? 0));
  const [jurisdiction, setJurisdiction] = useState(me?.org.jurisdiction ?? '');
  const [brandCol, setBrandCol] = useState(me?.org.showBrandColumn ?? false);
  const panBad = pan !== '' && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan);
  const ifscBad = bankIfsc !== '' && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc);
  const daysNum = Number(creditDays || '0');
  const daysBad = !Number.isInteger(daysNum) || daysNum < 0 || daysNum > 365;
  return (
    <div className="card">
      <h2>Business</h2>
      <Field label="Business name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <label className="check">
        <input type="checkbox" checked={neg} onChange={(e) => setNeg(e.target.checked)} /> Allow billing items the system shows as out of stock
      </label>
      <p className="muted small">Leave this off for accurate stock. Turn it on only if stock entry is not complete yet.</p>
      <h3>How GST shows on your bills</h3>
      <p className="muted small">GST rate for each item comes from its supplier (you can change it on the item). This only changes how prices are shown and added up.</p>
      <TaxModeChooser value={taxMode} onChange={setTaxMode} />
      <div className="field">
        <label htmlFor="bill-terms">Terms printed at the bottom of every bill</label>
        <textarea id="bill-terms" rows={3} maxLength={600} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={"One per line, e.g.\nExchange within 7 days with this bill and tags intact.\nNo exchange on cut fabric or sale items."} />
      </div>
      <h3>Printed bill</h3>
      <p className="muted small">Shop phone and address come from the store (Stores above).</p>
      <Field label="Line at the very top of the bill (optional)" value={billHeader} maxLength={80} placeholder="e.g. !! Shree Ganeshaya Namah !!" onChange={(e) => setBillHeader(e.target.value)} />
      <div className="row2">
        <Field label="PAN (optional)" value={pan} maxLength={10} placeholder="ABCDE1234F" onChange={(e) => setPan(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} error={panBad ? 'PAN is 10 characters, like ABCDE1234F' : null} />
        <Field label="Jurisdiction city (optional)" value={jurisdiction} maxLength={60} placeholder="e.g. Surat" onChange={(e) => setJurisdiction(e.target.value)} hint="Prints “Subject to <city> jurisdiction.”" />
      </div>
      <div className="row3">
        <Field label="Bank name" value={bankName} maxLength={80} placeholder="e.g. HDFC Bank" onChange={(e) => setBankName(e.target.value)} />
        <Field label="Account no." value={bankAccount} maxLength={30} placeholder="50200012345678" onChange={(e) => setBankAccount(e.target.value.replace(/[^0-9A-Za-z]/g, ''))} />
        <Field label="IFSC" value={bankIfsc} maxLength={11} placeholder="HDFC0001234" onChange={(e) => setBankIfsc(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} error={ifscBad ? 'IFSC is 11 characters, like HDFC0001234' : null} />
      </div>
      {bankDetails && !bankName && !bankAccount && !bankIfsc ? (
        <Field label="Bank details (old, free text)" value={bankDetails} maxLength={200} onChange={(e) => setBankDetails(e.target.value)} hint="Fill bank name, account and IFSC above instead; this is used only while those are blank." />
      ) : null}
      <div className="row2">
        <Field label="Default credit days for udhaar" inputMode="numeric" maxLength={3} value={creditDays} onChange={(e) => setCreditDays(e.target.value.replace(/\D/g, ''))} error={daysBad ? 'Use 0 to 365 days' : null} hint="Due date on udhaar bills. A buyer's own due days win." />
        <label className="check">
          <input type="checkbox" checked={brandCol} onChange={(e) => setBrandCol(e.target.checked)} /> Show a Brand / supplier column on the A4 bill
        </label>
      </div>
      <Alert>{error}</Alert>
      <Button
        busy={busy}
        disabled={panBad || ifscBad || daysBad}
        onClick={() =>
          void run(async () => {
            await patch('/org', {
              name, allowNegativeStock: neg, billTerms: terms, taxMode, billHeader, pan, bankDetails, bankName, bankAccount, bankIfsc,
              creditDays: daysNum, jurisdiction, showBrandColumn: brandCol,
            });
            await refresh();
          })
        }
      >
        Save
      </Button>
    </div>
  );
}

/** Where the next bill number continues from (this financial year, this store). */
function BillNumberCard() {
  const { storeId, isOwner } = useSession();
  const { data, reload } = useLoad(() => (storeId ? get(`/bills/next-no${qs({ storeId })}`) : Promise.resolve(null)), [storeId]);
  const [next, setNext] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  if (!isOwner || !data) return null;
  return (
    <div className="card">
      <h2>Next bill number</h2>
      <p className="muted small">
        The next bill will be <strong>{data.prefix}{data.next}</strong>. To continue from your old bill book, type the number to start from. A number can never be used twice. The cashier can also change the number on a single bill at the counter.
      </p>
      <div className="row2">
        <Field label="Next bill no." inputMode="numeric" maxLength={7} value={next} placeholder={String(data.next)} onChange={(e) => { setNext(e.target.value.replace(/\D/g, '')); setSaved(false); }} />
        <div className="field">
          <span className="sr-only">Save</span>
          <Button
            busy={busy}
            disabled={!next}
            onClick={() =>
              void run(async () => {
                await patch('/bills/next-no', { storeId, next: Number(next) });
                setNext('');
                setSaved(true);
                await reload();
              })
            }
          >
            Set number
          </Button>
        </div>
      </div>
      {saved ? <Alert kind="success">Saved. The next bill gets this number.</Alert> : null}
      <Alert>{error}</Alert>
    </div>
  );
}

function PasswordCard() {
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ currentPassword: '', newPassword: '' });
  const [done, setDone] = useState(false);
  return (
    <div className="card">
      <h2>Change my password</h2>
      <Field label="Current password" type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} />
      <Field label="New password" type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} hint="At least 8 characters. Logs you out on other devices." />
      <Alert>{error}</Alert>
      {done ? <Alert kind="success">Password changed.</Alert> : null}
      <Button
        busy={busy}
        onClick={() =>
          void run(async () => {
            await post('/auth/change-password', f);
            setF({ currentPassword: '', newPassword: '' });
            setDone(true);
          })
        }
      >
        Change password
      </Button>
    </div>
  );
}

function BackupCard() {
  return (
    <div className="card">
      <h2>Backup</h2>
      <p className="muted">
        Download every record of your business (items, stock, bills, customers, khata, suppliers, purchases) as one file to keep on your own computer or drive. It
        never changes anything, and passwords are not included. Your data is also kept safe on our server; this copy is yours.
      </p>
      <a className="btn btn-secondary" href="/api/org/backup" download>
        Download backup
      </a>
    </div>
  );
}

function DemoCard() {
  const { storeId } = useSession();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<{ items: number; bills: number } | null>(null);
  return (
    <div className="card">
      <h2>Demo items</h2>
      <p className="muted">
        For testing. Adds basic sample items through three sample supplier bills (sarees, shirts in sizes and colours, kurtis, fabric by the metre, dupattas, jeans,
        kids wear, bedsheets, a blazer at 18%), with prices set. Then makes 5 test sale bills with made-up customers, one of them on khata. Can be added once.
      </p>
      {done !== null ? <Alert kind="success">{done.items} demo items added with stock, and {done.bills} test bills made. See Bills & returns, Khata and Reports.</Alert> : null}
      <Alert>{error}</Alert>
      <Button variant="secondary" busy={busy} onClick={() => void run(async () => setDone(await post('/demo/load-items', { storeId })))}>
        Load demo items
      </Button>
    </div>
  );
}
