import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { get, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Pager, Select, useAction, useLoad } from '../components/ui';
import { ItemPicker } from '../components/ItemPicker';
import { dateOnly, dateTime, metresToCm, money, qtyText, paiseToInput, toPaise, variantLabel } from '../format';

/** The spec's two tabs on the Purchase screen. */
export function PurchaseTabs() {
  return (
    <div className="tabs no-print" role="tablist" aria-label="Purchase">
      <NavLink to="/purchases/new" role="tab" className={({ isActive }) => (isActive ? 'on' : '')}>
        New purchase
      </NavLink>
      <NavLink to="/purchases" end role="tab" className={({ isActive }) => (isActive ? 'on' : '')}>
        Purchase register
      </NavLink>
    </div>
  );
}

export function PurchasesPage() {
  const { storeId } = useSession();
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useLoad(() => get(`/purchases${qs({ storeId, page, pageSize: 50 })}`), [storeId, page]);
  return (
    <div>
      <PageHead title="Purchase">
        <Link className="btn btn-secondary" to="/purchases/restock" title="Add more stock of items you already have, without a full supplier bill">
          Quick restock
        </Link>
        <Link className="btn btn-primary" to="/purchases/new">
          New purchase
        </Link>
      </PageHead>
      <PurchaseTabs />
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.purchases.length === 0 ? (
        <Empty>No purchases yet. Use "New purchase" when a supplier's bill arrives.</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table className="register">
              <thead>
                <tr>
                  <th>Entry no.</th>
                  <th>Date</th>
                  <th>Supplier</th>
                  <th>Their bill no.</th>
                  <th className="num">Items</th>
                  <th className="num">Taxable</th>
                  <th className="num">GST</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.purchases.map((p: any) => (
                  <tr key={p.id}>
                    <td>
                      <Link to={`/purchases/${p.id}`}>{p.purchaseNo ? `P-${p.purchaseNo}` : 'View'}</Link>
                    </td>
                    <td>{p.supplierBillDate ? dateOnly(p.supplierBillDate) : dateTime(p.createdAt)}</td>
                    <td>{p.supplierName ?? <span className="muted">–</span>}</td>
                    <td>{p.supplierInvoiceNo || <span className="muted">–</span>}</td>
                    <td className="num">{[p.totalPcs ? `${p.totalPcs} pc` : '', p.totalCm ? qtyText(p.totalCm, 'm') : ''].filter(Boolean).join(' + ') || '–'}</td>
                    <td className="num">{p.taxablePaise ? money(p.taxablePaise) : '–'}</td>
                    <td className="num">{p.gstPaise ? money(p.gstPaise) : '–'}</td>
                    <td className="num">
                      <strong>{money(p.totalCostPaise)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
              {data.totals ? (
                <tfoot>
                  <tr>
                    <th colSpan={5}>Total ({data.total} purchases)</th>
                    <th className="num">{money(data.totals.taxablePaise)}</th>
                    <th className="num">{money(data.totals.gstPaise)}</th>
                    <th className="num">{money(data.totals.totalPaise)}</th>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
    </div>
  );
}

export function NewPurchasePage() {
  const { storeId } = useSession();
  const navigate = useNavigate();
  const suppliers = useLoad(() => get('/suppliers'), []);
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [lines, setLines] = useState<{ v: any; qty: string; cost: string }[]>([]);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const { busy, error, run } = useAction();

  const add = (v: any) => {
    if (lines.some((l) => l.v.id === v.id)) return;
    setLines([...lines, { v, qty: '1', cost: v.costPaise ? paiseToInput(v.costPaise) : '' }]);
  };
  const units = (l: { v: any; qty: string }) => (l.v.unit === 'm' ? (metresToCm(l.qty) ?? 0) : Number(l.qty) || 0);
  const lineCost = (l: { v: any; qty: string; cost: string }) => Math.round((units(l) * (toPaise(l.cost) ?? 0)) / (l.v.unit === 'm' ? 100 : 1));
  const total = lines.reduce((a, l) => a + lineCost(l), 0);

  const save = () =>
    void run(async () => {
      if (!lines.length) throw new Error('Add at least one item.');
      const body = lines.map((l, i) => {
        const qty = units(l);
        const cost = toPaise(l.cost);
        if (!Number.isInteger(qty) || qty < 1) throw new Error(`Row ${i + 1}: enter ${l.v.unit === 'm' ? 'the metres' : 'a quantity'}.`);
        if (cost === null) throw new Error(`Row ${i + 1}: check the cost.`);
        return { variantId: l.v.id, qty, costPaise: cost };
      });
      await post('/purchases', { storeId, supplierId: supplierId || null, supplierInvoiceNo: invoiceNo, lines: body });
      navigate('/purchases');
    });

  return (
    <div>
      <PageHead title="Receive goods" />
      <div className="card">
        <div className="grid2">
          <div>
            <Select label="Supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">No supplier</option>
              {suppliers.data?.suppliers.map((s: any) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <button className="link" onClick={() => setAddingSupplier(true)}>
              + New supplier
            </button>
          </div>
          <Field label="Supplier invoice number" value={invoiceNo} maxLength={40} onChange={(e) => setInvoiceNo(e.target.value)} />
        </div>
      </div>
      <div className="card">
        <h2>Items received</h2>
        <ItemPicker storeId={storeId} onPick={add} />
        {lines.length ? (
          <table className="edit-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Qty (pc or m)</th>
                <th>Cost ₹ each / per m</th>
                <th className="num">Line cost</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.v.id}>
                  <td>
                    {l.v.productName} <span className="muted">{variantLabel(l.v)}</span>
                  </td>
                  <td><input aria-label="Quantity" inputMode={l.v.unit === 'm' ? 'decimal' : 'numeric'} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: l.v.unit === 'm' ? e.target.value : e.target.value.replace(/\D/g, '') } : x)))} /> {l.v.unit === 'm' ? 'm' : ''}</td>
                  <td><input aria-label="Cost" inputMode="decimal" value={l.cost} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, cost: e.target.value } : x)))} /></td>
                  <td className="num">{money(lineCost(l))}</td>
                  <td><button className="icon-btn" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>Scan or search the items that arrived.</Empty>
        )}
        <p>
          <strong>Total cost: {money(total)}</strong>
        </p>
      </div>
      <Alert>{error}</Alert>
      <div className="form-actions">
        <Button busy={busy} onClick={save}>
          Add to stock
        </Button>
      </div>
      {addingSupplier ? (
        <SupplierModal
          onClose={() => setAddingSupplier(false)}
          onSaved={(s) => {
            setAddingSupplier(false);
            suppliers.setData({ suppliers: [...(suppliers.data?.suppliers ?? []), s] });
            setSupplierId(s.id);
          }}
        />
      ) : null}
    </div>
  );
}

function SupplierModal({ onClose, onSaved }: { onClose: () => void; onSaved: (s: any) => void }) {
  const [f, setF] = useState({ name: '', phone: '', gstin: '' });
  const { busy, error, run } = useAction();
  return (
    <Modal title="New supplier" onClose={onClose}>
      <Field label="Name" value={f.name} maxLength={160} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <Field label="Phone" value={f.phone} maxLength={20} onChange={(e) => setF({ ...f, phone: e.target.value })} />
      <Field label="GSTIN" value={f.gstin} maxLength={15} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} />
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} onClick={() => void run(async () => onSaved((await post('/suppliers', f)).supplier))}>
          Save
        </Button>
      </div>
    </Modal>
  );
}
