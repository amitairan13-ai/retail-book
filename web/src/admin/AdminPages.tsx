import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { qs } from '../api';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { dateOnly, dateTime, money0, roleName } from '../format';
import { ACTION_NAMES, PLAN_NAMES, aget, apatch, apost } from './adminApi';

function Stat({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="stat card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub ? <div className="small muted">{sub}</div> : null}
    </div>
  );
}

const when = (iso: string | null | undefined) => (iso ? dateTime(iso) : 'Never');

function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${status === 'active' ? 'badge-received' : 'badge-danger'}`}>{status === 'active' ? 'Active' : 'Suspended'}</span>;
}

/** Simple bar chart with no library: one bar per day. */
function Bars({ data, label }: { data: { day: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="bars" role="img" aria-label={label}>
      {data.map((d) => (
        <div key={d.day} className="bar" title={`${dateOnly(d.day)}: ${d.value}`}>
          <span style={{ height: `${(d.value / max) * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

// ---------------- Overview ----------------

export function OverviewPage() {
  const { data, error, loading, reload } = useLoad(() => aget('/overview'), []);
  return (
    <div>
      <PageHead title="Overview">
        <Button variant="secondary" onClick={() => void reload()} busy={loading}>
          Refresh
        </Button>
      </PageHead>
      <Alert onRetry={reload}>{error}</Alert>
      {!data && loading ? <Loading /> : null}
      {data ? (
        <>
          <div className="stats">
            <Stat label="Shops" value={data.shops.total} sub={`${data.shops.active} active · ${data.shops.suspended} suspended`} />
            <Stat label="New shops (7 days)" value={data.shops.signups7d} sub={`${data.shops.signups30d} in 30 days`} />
            <Stat label="Shops billing (7 days)" value={data.shops.billing7d} />
            <Stat label="Stores" value={data.stores} sub={`${data.users} staff logins`} />
            <Stat label="Bills today" value={data.bills.today} sub={money0(data.bills.salesTodayPaise)} />
            <Stat label="Bills (30 days)" value={data.bills.last30d} sub={money0(data.bills.sales30dPaise)} />
            <Stat label="Server errors (24h)" value={data.errors24h} />
          </div>
          <div className="grid2">
            <div className="card">
              <h2>Plans</h2>
              <table>
                <tbody>
                  {(['starter', 'growth', 'chain'] as const).map((p) => (
                    <tr key={p}>
                      <td>
                        <Link to={`/admin/shops${qs({ plan: p })}`}>{PLAN_NAMES[p]}</Link>
                      </td>
                      <td className="num">{data.plans[p]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h2>New shops per day (30 days)</h2>
              <Bars data={data.daily.map((d: any) => ({ day: d.day, value: d.signups }))} label="New shops per day" />
              <h2 style={{ marginTop: '1rem' }}>Bills per day (30 days)</h2>
              <Bars data={data.daily.map((d: any) => ({ day: d.day, value: d.bills }))} label="Bills per day" />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

// ---------------- Shops list ----------------

export function ShopsPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const query = useDebounced(q.trim(), 300);
  const status = params.get('status') ?? '';
  const plan = params.get('plan') ?? '';
  const sort = params.get('sort') ?? 'newest';
  const pg = Math.max(1, Number(params.get('page')) || 1);
  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const { data, error, loading, reload } = useLoad(
    () => aget(`/shops${qs({ q: query, status, plan, sort, page: pg })}`),
    [query, status, plan, sort, pg],
  );

  return (
    <div>
      <PageHead title="Shops" />
      <div className="filters">
        <input type="search" placeholder="Search shop, owner name, mobile, store or GSTIN" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search shops" />
        <select value={status} onChange={(e) => setParam('status', e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
        <select value={plan} onChange={(e) => setParam('plan', e.target.value)} aria-label="Plan">
          <option value="">All plans</option>
          <option value="starter">Starter</option>
          <option value="growth">Growth</option>
          <option value="chain">Chain</option>
        </select>
        <select value={sort} onChange={(e) => setParam('sort', e.target.value)} aria-label="Sort">
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name A to Z</option>
          <option value="sales">Most sales (30 days)</option>
          <option value="active">Recently billing</option>
        </select>
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {!data && loading ? <Loading /> : null}
      {data && !data.shops.length ? <Empty>No shops match.</Empty> : null}
      {data && data.shops.length ? (
        <>
          <p className="muted small">{data.total} shop{data.total === 1 ? '' : 's'}</p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Shop</th>
                  <th>Owner</th>
                  <th>Plan</th>
                  <th className="num">Stores</th>
                  <th className="num">Staff</th>
                  <th className="num">Bills (30d)</th>
                  <th className="num">Sales (30d)</th>
                  <th>Last bill</th>
                  <th>Joined</th>
                </tr>
              </thead>
              <tbody>
                {data.shops.map((s: any) => (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/admin/shops/${s.id}`}>
                        <strong>{s.name}</strong>
                      </Link>
                      {s.status !== 'active' ? <StatusBadge status={s.status} /> : null}
                    </td>
                    <td>
                      {s.ownerName}
                      <div className="small muted mono">{s.ownerMobile}</div>
                    </td>
                    <td>
                      {PLAN_NAMES[s.plan]}
                      {s.overPlan ? <span className="badge" title={`Plan allows ${s.storeLimit} store(s)`}>Over plan</span> : null}
                    </td>
                    <td className="num">{s.stores}</td>
                    <td className="num">{s.users}</td>
                    <td className="num">{s.bills30d}</td>
                    <td className="num">{money0(s.sales30dPaise)}</td>
                    <td className="small">{when(s.lastBillAt)}</td>
                    <td className="small">{dateOnly(s.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(p) => setParam('page', String(p))} />
        </>
      ) : null}
    </div>
  );
}

// ---------------- Shop detail ----------------

export function ShopDetailPage() {
  const { id = '' } = useParams();
  const { data, error, loading, reload } = useLoad(() => aget(`/shops/${encodeURIComponent(id)}`), [id]);
  const [dialog, setDialog] = useState<null | 'suspend' | 'reactivate' | { resetUser: any }>(null);

  if (!data) return error ? <Alert onRetry={reload}>{error}</Alert> : loading ? <Loading /> : null;
  const { shop, stores, users, usage, daily, audit } = data;

  return (
    <div>
      <p className="small">
        <Link to="/admin/shops">← All shops</Link>
      </p>
      <PageHead title={shop.name}>
        <StatusBadge status={shop.status} />
        {shop.status === 'active' ? (
          <Button variant="danger" onClick={() => setDialog('suspend')}>
            Suspend shop
          </Button>
        ) : (
          <Button onClick={() => setDialog('reactivate')}>Reactivate shop</Button>
        )}
      </PageHead>
      <Alert onRetry={reload}>{error}</Alert>
      {shop.status === 'suspended' ? (
        <Alert kind="warn">
          Suspended {when(shop.suspendedAt)}. Reason: {shop.suspendedReason || 'not given'}. Nobody in this shop can log in.
        </Alert>
      ) : null}

      <div className="stats">
        <Stat label="Bills (30 days)" value={usage.bills30d} sub={money0(usage.sales30dPaise)} />
        <Stat label="Bills (all time)" value={usage.billsTotal} sub={money0(usage.salesTotalPaise)} />
        <Stat label="Products" value={usage.products} sub={`${usage.variants} sizes/colours`} />
        <Stat label="Customers" value={usage.customers} />
        <Stat label="Returns" value={usage.returns} />
        <Stat label="Last bill" value={usage.lastBillAt ? dateOnly(usage.lastBillAt) : 'Never'} />
      </div>

      <div className="grid2">
        <PlanCard shop={shop} activeStores={stores.filter((s: any) => s.active).length} onChanged={reload} />
        <div className="card">
          <h2>Bills per day (14 days)</h2>
          <Bars data={daily.map((d: any) => ({ day: d.day, value: d.bills }))} label="Bills per day" />
          <p className="small muted">Joined {dateOnly(shop.createdAt)}</p>
        </div>
      </div>

      <h2>Stores</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Store</th>
              <th>Code</th>
              <th>GSTIN</th>
              <th className="num">Bills (30d)</th>
              <th className="num">Sales (30d)</th>
              <th>Last bill</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((s: any) => (
              <tr key={s.id}>
                <td>
                  {s.name}
                  {!s.active ? <span className="badge badge-cancelled">Closed</span> : null}
                </td>
                <td className="mono">{s.code}</td>
                <td className="mono">{s.gstin ?? '–'}</td>
                <td className="num">{s.bills30d}</td>
                <td className="num">{money0(s.sales30dPaise)}</td>
                <td className="small">{when(s.lastBillAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Staff logins</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Mobile</th>
              <th>Role</th>
              <th>Store</th>
              <th>Last login</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u: any) => (
              <tr key={u.id}>
                <td>
                  {u.name}
                  {!u.active ? <span className="badge badge-cancelled">Off</span> : null}
                  {u.mustChangePassword ? <span className="badge">Temp password</span> : null}
                </td>
                <td className="mono">{u.mobile}</td>
                <td>{roleName[u.role]}</td>
                <td>{u.storeName ?? 'All stores'}</td>
                <td className="small">{when(u.lastLoginAt)}</td>
                <td className="actions">
                  <Button variant="secondary" onClick={() => setDialog({ resetUser: u })}>
                    Reset password
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Admin actions on this shop</h2>
      {audit.length ? (
        <div className="table-wrap">
          <table>
            <tbody>
              {audit.map((a: any) => (
                <tr key={a.id}>
                  <td className="small">{dateTime(a.createdAt)}</td>
                  <td>{ACTION_NAMES[a.action] ?? a.action}</td>
                  <td className="small muted">{describe(a.details)}</td>
                  <td className="small muted">{a.adminName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No admin actions yet.</Empty>
      )}

      {dialog === 'suspend' ? <SuspendDialog shopId={shop.id} name={shop.name} onClose={() => setDialog(null)} onDone={reload} /> : null}
      {dialog === 'reactivate' ? <ReactivateDialog shopId={shop.id} name={shop.name} onClose={() => setDialog(null)} onDone={reload} /> : null}
      {dialog && typeof dialog === 'object' ? <ResetDialog shopId={shop.id} user={dialog.resetUser} onClose={() => setDialog(null)} onDone={reload} /> : null}
    </div>
  );
}

function describe(details: Record<string, unknown> | null): string {
  if (!details) return '';
  const parts: string[] = [];
  if (details.reason) parts.push(`Reason: ${details.reason}`);
  if (details.from && details.to) parts.push(`${PLAN_NAMES[String(details.from)] ?? details.from} → ${PLAN_NAMES[String(details.to)] ?? details.to}`);
  if (details.name) parts.push(`${details.name} (${details.mobile})`);
  if (details.email) parts.push(String(details.email));
  if (details.mobile && !details.name) parts.push(String(details.mobile));
  return parts.join(' · ');
}

function PlanCard({ shop, activeStores, onChanged }: { shop: any; activeStores: number; onChanged: () => Promise<void> }) {
  const [plan, setPlan] = useState(shop.plan);
  const { busy, error, run } = useAction();
  return (
    <div className="card">
      <h2>Plan</h2>
      <p>
        <strong>{PLAN_NAMES[shop.plan]}</strong> · {activeStores} of {shop.storeLimit} store{shop.storeLimit === 1 ? '' : 's'} used
        {shop.overPlan ? <span className="badge">Over plan</span> : null}
      </p>
      <Select label="Change plan to" value={plan} onChange={(e) => setPlan(e.target.value)}>
        <option value="starter">Starter (1 store)</option>
        <option value="growth">Growth (2 to 4 stores)</option>
        <option value="chain">Chain (5 to 50 stores)</option>
      </Select>
      <Alert>{error}</Alert>
      <Button
        busy={busy}
        disabled={plan === shop.plan}
        onClick={() =>
          void run(async () => {
            await apatch(`/shops/${shop.id}/plan`, { plan });
            await onChanged();
          })
        }
      >
        Save plan
      </Button>
    </div>
  );
}

function SuspendDialog({ shopId, name, onClose, onDone }: { shopId: string; name: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Suspend ${name}?`} onClose={onClose}>
      <p>Everyone in this shop is logged out at once and can't log in until you reactivate it. Their data is kept safe.</p>
      <Field label="Reason (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          busy={busy}
          disabled={reason.trim().length < 3}
          onClick={() =>
            void run(async () => {
              await apost(`/shops/${shopId}/suspend`, { reason: reason.trim() });
              await onDone();
              onClose();
            })
          }
        >
          Suspend shop
        </Button>
      </div>
    </Modal>
  );
}

function ReactivateDialog({ shopId, name, onClose, onDone }: { shopId: string; name: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Reactivate ${name}?`} onClose={onClose}>
      <p>The shop's staff can log in again straight away.</p>
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          onClick={() =>
            void run(async () => {
              await apost(`/shops/${shopId}/reactivate`);
              await onDone();
              onClose();
            })
          }
        >
          Reactivate
        </Button>
      </div>
    </Modal>
  );
}

function ResetDialog({ shopId, user, onClose, onDone }: { shopId: string; user: any; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [temp, setTemp] = useState<string | null>(null);
  return (
    <Modal title={`Reset password for ${user.name}`} onClose={onClose}>
      {temp ? (
        <>
          <Alert kind="success">Done. They have been logged out everywhere.</Alert>
          <p>
            Temporary password for <span className="mono">{user.mobile}</span>:
          </p>
          <p className="temp-password mono">{temp}</p>
          <p className="small muted">Share it with them privately. It is shown only once. They must choose a new password when they log in.</p>
          <div className="modal-actions">
            <Button onClick={onClose}>Close</Button>
          </div>
        </>
      ) : (
        <>
          <p>
            This makes a new temporary password for <strong>{user.name}</strong> ({roleName[user.role]}, {user.mobile}) and logs them out everywhere.
          </p>
          <Alert>{error}</Alert>
          <div className="modal-actions">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="danger"
              busy={busy}
              onClick={() =>
                void run(async () => {
                  const r = await apost<{ tempPassword: string }>(`/shops/${shopId}/users/${user.id}/reset-password`);
                  setTemp(r.tempPassword);
                  await onDone();
                })
              }
            >
              Reset password
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ---------------- System health ----------------

function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export function HealthPage() {
  const { data, error, loading, reload } = useLoad(() => aget('/health'), []);
  return (
    <div>
      <PageHead title="System health">
        <Button variant="secondary" onClick={() => void reload()} busy={loading}>
          Refresh
        </Button>
      </PageHead>
      <Alert onRetry={reload}>{error}</Alert>
      {!data && loading ? <Loading /> : null}
      {data ? (
        <>
          <Alert kind={data.status === 'ok' ? 'success' : 'warn'}>
            {data.status === 'ok' ? 'Everything looks healthy.' : 'Something needs attention: many errors in the last hour or a slow database.'}
          </Alert>
          <div className="stats">
            <Stat label="Database response" value={`${data.database.latencyMs} ms`} sub={`Postgres ${data.database.version}`} />
            <Stat label="Database size" value={`${data.database.sizeMb} MB`} sub={`${data.database.connections} of ${data.database.maxConnections} connections`} />
            <Stat label="App running for" value={uptime(data.app.uptimeSeconds)} sub={`${data.app.environment}${data.app.commit ? ' · ' + data.app.commit : ''}`} />
            <Stat label="Memory" value={`${data.app.memoryMb.rss} MB`} sub={`Node ${data.app.node}`} />
            <Stat label="Errors (last hour)" value={data.errors.lastHour} sub={`${data.errors.last24h} in 24h · ${data.errors.last7d} in 7 days`} />
          </div>
          <h2>Recent server errors</h2>
          {data.errors.recent.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Request</th>
                    <th>Shop</th>
                    <th>Error</th>
                    <th>Request ID</th>
                  </tr>
                </thead>
                <tbody>
                  {data.errors.recent.map((e: any) => (
                    <tr key={e.id}>
                      <td className="small">{dateTime(e.createdAt)}</td>
                      <td className="mono small">
                        {e.method} {e.route}
                      </td>
                      <td className="small">{e.orgId ? <Link to={`/admin/shops/${e.orgId}`}>{e.orgName ?? 'Shop'}</Link> : '–'}</td>
                      <td className="small">{e.message}</td>
                      <td className="mono small">{e.requestId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>No server errors in the last 30 days.</Empty>
          )}
          <h2>Database updates applied</h2>
          <ul className="small">
            {data.migrations.map((m: any) => (
              <li key={m.name}>
                <span className="mono">{m.name}</span> · {dateTime(m.appliedAt)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

// ---------------- Audit log ----------------

export function AuditPage() {
  const [pg, setPg] = useState(1);
  const { data, error, loading, reload } = useLoad(() => aget(`/audit${qs({ page: pg })}`), [pg]);
  return (
    <div>
      <PageHead title="Audit log" />
      <p className="muted small">Every admin login and action, kept permanently.</p>
      <Alert onRetry={reload}>{error}</Alert>
      {!data && loading ? <Loading /> : null}
      {data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Action</th>
                  <th>Shop</th>
                  <th>Details</th>
                  <th>Admin</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((a: any) => (
                  <tr key={a.id}>
                    <td className="small">{dateTime(a.createdAt)}</td>
                    <td>{ACTION_NAMES[a.action] ?? a.action}</td>
                    <td>{a.orgId ? <Link to={`/admin/shops/${a.orgId}`}>{a.orgName}</Link> : '–'}</td>
                    <td className="small muted">{describe(a.details)}</td>
                    <td className="small">{a.adminName ?? '–'}</td>
                    <td className="mono small">{a.ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPg} />
        </>
      ) : null}
    </div>
  );
}

// ---------------- Account ----------------

export function AccountPage() {
  const me = useLoad(() => aget<{ admin: { name: string; mobile: string | null; twoFactor: boolean } }>('/me'), []);
  const twoFactor = !!me.data?.admin.twoFactor;
  return (
    <div className="narrow">
      <PageHead title="Account" />
      <Alert onRetry={me.reload}>{me.error}</Alert>
      {me.data ? (
        <p className="muted">
          {me.data.admin.name} · logs in with <span className="mono">{me.data.admin.mobile}</span>
        </p>
      ) : null}
      <ChangePasswordCard twoFactor={twoFactor} />
      {me.data ? <TwoFactorCard enabled={twoFactor} onChanged={me.reload} /> : null}
    </div>
  );
}

function ChangePasswordCard({ twoFactor }: { twoFactor: boolean }) {
  const [f, setF] = useState({ currentPassword: '', newPassword: '', newPassword2: '', code: '' });
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="card">
      <h2>Change admin password</h2>
      <Field label="Current password" type="password" value={f.currentPassword} onChange={set('currentPassword')} autoComplete="current-password" />
      <Field label="New password" type="password" value={f.newPassword} onChange={set('newPassword')} autoComplete="new-password" hint="At least 12 characters." />
      <Field label="New password again" type="password" value={f.newPassword2} onChange={set('newPassword2')} autoComplete="new-password" />
      {twoFactor ? <Field label="6-digit code" value={f.code} onChange={set('code')} inputMode="numeric" autoComplete="one-time-code" maxLength={7} /> : null}
      <Alert>{error}</Alert>
      {done ? <Alert kind="success">Password changed. Other devices were logged out.</Alert> : null}
      <Button
        busy={busy}
        onClick={() =>
          void run(async () => {
            if (f.newPassword !== f.newPassword2) throw new Error('The two new passwords do not match.');
            await apost('/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword, code: f.code.replace(/\s/g, '') });
            setF({ currentPassword: '', newPassword: '', newPassword2: '', code: '' });
            setDone(true);
          })
        }
      >
        Change password
      </Button>
    </div>
  );
}

function TwoFactorCard({ enabled, onChanged }: { enabled: boolean; onChanged: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const { busy, error, run } = useAction();
  const reset = () => {
    setPassword('');
    setCode('');
    setSetup(null);
  };
  return (
    <div className="card">
      <h2>Extra security: authenticator app {enabled ? <span className="badge badge-received">On</span> : <span className="badge badge-cancelled">Off</span>}</h2>
      <p className="small">
        Recommended. With it on, logging in also needs a 6-digit code from Google Authenticator on your phone, so a stolen password alone can't open the console.
      </p>
      {enabled ? (
        <>
          <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          <Field label="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} />
          <Alert>{error}</Alert>
          <Button
            variant="danger"
            busy={busy}
            onClick={() =>
              void run(async () => {
                await apost('/2fa/disable', { password, code: code.replace(/\s/g, '') });
                reset();
                await onChanged();
              })
            }
          >
            Turn off
          </Button>
        </>
      ) : setup ? (
        <>
          <ol className="small setup-steps">
            <li>Open Google Authenticator (or Microsoft Authenticator, Authy) on your phone.</li>
            <li>Tap + and scan this code.</li>
          </ol>
          <div className="center">
            <img src={setup.qr} alt="QR code for your authenticator app" width={200} height={200} />
          </div>
          <p className="small muted center">
            Can't scan? Enter this key: <span className="mono break">{setup.secret}</span>
          </p>
          <Field label="6-digit code from the app" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} />
          <Alert>{error}</Alert>
          <Button
            busy={busy}
            onClick={() =>
              void run(async () => {
                await apost('/2fa/enable', { secret: setup.secret, code: code.replace(/\s/g, '') });
                reset();
                await onChanged();
              })
            }
          >
            Turn on
          </Button>
        </>
      ) : (
        <>
          <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          <Alert>{error}</Alert>
          <Button
            busy={busy}
            onClick={() =>
              void run(async () => {
                setSetup(await apost<{ secret: string; qr: string }>('/2fa/start', { password }));
                setPassword('');
              })
            }
          >
            Set up authenticator app
          </Button>
        </>
      )}
    </div>
  );
}
