import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, qs } from '../api';
import { Alert, Empty, Loading, PageHead, Pager, useDebounced, useLoad } from '../components/ui';
import { dateOnly, dateTime, money } from '../format';
import { KhataLedger } from './Khata';

export function CustomersPage() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/customers${qs({ q: dq, page, pageSize: 50 })}`), [dq, page]);
  return (
    <div>
      <PageHead title="Customers" />
      <div className="filters">
        <input aria-label="Search customers" placeholder="Mobile or name" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.customers.length === 0 ? (
        <Empty>No customers yet. Type a name or mobile number at billing to save customers.</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th className="num">Visits</th>
                  <th className="num">Spent</th>
                  <th>Last visit</th>
                </tr>
              </thead>
              <tbody>
                {data.customers.map((c: any) => (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/customers/${c.id}`}>{c.name || c.mobile}</Link>
                      {c.name ? <div className="muted small">{c.mobile}</div> : null}
                      {c.khataBalancePaise > 0 ? <span className="badge">Owes {money(c.khataBalancePaise)}</span> : null}
                    </td>
                    <td className="num">{c.billCount}</td>
                    <td className="num">{money(c.totalSpentPaise)}</td>
                    <td>{c.lastVisit ? dateOnly(c.lastVisit) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
    </div>
  );
}

export function CustomerDetailPage() {
  const { id } = useParams();
  const { data, error, loading, reload } = useLoad(() => get(`/customers/${id}`), [id]);
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const c = data!.customer;
  const spent = c.bills.reduce((a: number, b: any) => a + b.totalPaise, 0);
  return (
    <div>
      <PageHead title={c.name || c.mobile} />
      <p className="muted">
        {c.mobile || 'No mobile'} · customer since {dateOnly(c.createdAt)} · {c.bills.length} bills · {money(spent)} spent
      </p>
      {c.openCredit.length ? (
        <Alert kind="info">
          Store credit available: {c.openCredit.map((n: any) => `${n.noteNo} (${money(n.balancePaise)})`).join(', ')}
        </Alert>
      ) : null}
      {c.gstin ? (
        <p className="muted">
          {c.businessName} · GSTIN {c.gstin}
        </p>
      ) : null}
      <KhataLedger customerId={c.id} name={c.name} mobile={c.mobile} />
      {c.bills.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Bill</th>
                <th>Date</th>
                <th>Store</th>
                <th className="num">Items</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {c.bills.map((b: any) => (
                <tr key={b.id}>
                  <td>
                    <Link to={`/bills/${b.id}`}>{b.invoiceNo}</Link>
                  </td>
                  <td>{dateTime(b.createdAt)}</td>
                  <td>{b.storeName}</td>
                  <td className="num">{b.itemCount}</td>
                  <td className="num">{money(b.totalPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No purchases yet.</Empty>
      )}
    </div>
  );
}
