import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, patch, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { money, paiseToInput, rate, toPaise, variantLabel } from '../format';

const GST_RATES = [0, 300, 500, 1200, 1800, 2800];

export function ProductsPage() {
  const { storeId, canManage } = useSession();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/products${qs({ q: dq, page, pageSize: 30, storeId })}`), [dq, page, storeId]);

  return (
    <div>
      <PageHead title="Products">
        {canManage ? (
          <>
            <Link className="btn btn-secondary" to="/labels">
              Print labels
            </Link>
            <Link className="btn btn-primary" to="/products/new">
              Add product
            </Link>
          </>
        ) : null}
      </PageHead>
      <div className="filters">
        <input aria-label="Search products" placeholder="Search name, brand, category, SKU or barcode" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.products.length === 0 ? (
        <Empty>{dq ? 'Nothing matches that search.' : 'No products yet. Add your first product to start billing.'}</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Sizes / colours</th>
                  <th className="num">Price</th>
                  <th className="num">Stock here</th>
                </tr>
              </thead>
              <tbody>
                {data.products.map((p: any) => {
                  const prices = p.variants.map((v: any) => v.pricePaise);
                  const lo = Math.min(...prices);
                  const hi = Math.max(...prices);
                  return (
                    <tr key={p.id} className={p.active ? '' : 'inactive'}>
                      <td>
                        <Link to={`/products/${p.id}`}>{p.name}</Link>
                        <div className="muted small">{[p.brand, p.category, p.hsn && `HSN ${p.hsn}`].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="small">{p.variants.map((v: any) => variantLabel(v) || v.sku).join(', ')}</td>
                      <td className="num">{prices.length ? (lo === hi ? money(lo) : `${money(lo)} – ${money(hi)}`) : '–'}</td>
                      <td className="num">{p.variants.reduce((a: number, v: any) => a + Number(v.stock), 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={30} total={data.total} onPage={setPage} />
        </>
      ) : null}
    </div>
  );
}

interface VariantDraft {
  size: string;
  colour: string;
  mrp: string;
  price: string;
  cost: string;
  barcode: string;
  reorder: string;
}

export function NewProductPage() {
  const navigate = useNavigate();
  const { busy, error, setError, run } = useAction();
  const [p, setP] = useState({ name: '', category: '', brand: '', hsn: '', gstMode: 'apparel', gstRateBp: '500' });
  const [sizes, setSizes] = useState('S, M, L, XL');
  const [colours, setColours] = useState('');
  const [base, setBase] = useState({ mrp: '', price: '', cost: '' });
  const [variants, setVariants] = useState<VariantDraft[]>([]);

  const generate = () => {
    const ss = sizes.split(',').map((s) => s.trim()).filter(Boolean);
    const cs = colours.split(',').map((s) => s.trim()).filter(Boolean);
    const combos: VariantDraft[] = [];
    for (const s of ss.length ? ss : ['']) for (const c of cs.length ? cs : ['']) combos.push({ size: s, colour: c, mrp: base.mrp, price: base.price || base.mrp, cost: base.cost, barcode: '', reorder: '2' });
    if (combos.length > 200) return setError('That makes more than 200 variants. Use fewer sizes or colours.');
    setVariants(combos);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (!variants.length) throw new Error('Click "Make sizes and colours" to create the variants first.');
      const vs = variants.map((v, i) => {
        const mrp = toPaise(v.mrp);
        const price = toPaise(v.price || v.mrp);
        const cost = toPaise(v.cost);
        if (mrp === null || price === null || cost === null || mrp === 0) throw new Error(`Row ${i + 1}: check MRP, price and cost.`);
        if (price > mrp) throw new Error(`Row ${i + 1}: selling price is more than MRP.`);
        return { size: v.size, colour: v.colour, mrpPaise: mrp, pricePaise: price, costPaise: cost, barcode: v.barcode.trim() || undefined, reorderLevel: Number(v.reorder) || 0 };
      });
      const res = await post('/products', {
        product: { name: p.name, category: p.category, brand: p.brand, hsn: p.hsn, gstMode: p.gstMode, gstRateBp: p.gstMode === 'fixed' ? Number(p.gstRateBp) : null },
        variants: vs,
      });
      navigate(`/products/${res.product.id}`);
    });
  };

  const setV = (i: number, k: keyof VariantDraft, val: string) => setVariants(variants.map((v, j) => (j === i ? { ...v, [k]: val } : v)));

  return (
    <form onSubmit={submit}>
      <PageHead title="Add product" />
      <div className="card">
        <div className="grid2">
          <Field label="Product name" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} required maxLength={160} hint="e.g. Cotton Kurta, Slim Fit Jeans" />
          <Field label="Brand" value={p.brand} onChange={(e) => setP({ ...p, brand: e.target.value })} maxLength={60} />
          <Field label="Category" value={p.category} onChange={(e) => setP({ ...p, category: e.target.value })} maxLength={60} hint="e.g. Kurta, Saree, Jeans" />
          <Field label="HSN code" value={p.hsn} onChange={(e) => setP({ ...p, hsn: e.target.value.replace(/\D/g, '') })} maxLength={8} hint="Readymade garments are usually 61xx or 62xx." />
          <Select label="GST" value={p.gstMode} onChange={(e) => setP({ ...p, gstMode: e.target.value })}>
            <option value="apparel">Clothing: 5% up to ₹2,500 a piece, 18% above</option>
            <option value="fixed">Fixed rate (footwear, accessories…)</option>
          </Select>
          {p.gstMode === 'fixed' ? (
            <Select label="GST rate" value={p.gstRateBp} onChange={(e) => setP({ ...p, gstRateBp: e.target.value })}>
              {GST_RATES.map((r) => (
                <option key={r} value={r}>
                  {rate(r)}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
      </div>
      <div className="card">
        <h2>Sizes and colours</h2>
        <div className="grid2">
          <Field label="Sizes (comma separated)" value={sizes} onChange={(e) => setSizes(e.target.value)} hint="e.g. S, M, L, XL or 28, 30, 32" />
          <Field label="Colours (comma separated)" value={colours} onChange={(e) => setColours(e.target.value)} hint="Leave blank if only one colour" />
          <Field label="MRP ₹" value={base.mrp} inputMode="decimal" onChange={(e) => setBase({ ...base, mrp: e.target.value })} />
          <Field label="Selling price ₹" value={base.price} inputMode="decimal" onChange={(e) => setBase({ ...base, price: e.target.value })} hint="Leave blank to sell at MRP" />
          <Field label="Cost price ₹" value={base.cost} inputMode="decimal" onChange={(e) => setBase({ ...base, cost: e.target.value })} hint="Only owners and managers see this" />
        </div>
        <Button type="button" variant="secondary" onClick={generate}>
          Make sizes and colours
        </Button>
        {variants.length ? (
          <div className="table-wrap">
            <table className="edit-table">
              <thead>
                <tr>
                  <th>Size</th>
                  <th>Colour</th>
                  <th>MRP ₹</th>
                  <th>Price ₹</th>
                  <th>Cost ₹</th>
                  <th>Barcode</th>
                  <th>Reorder at</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {variants.map((v, i) => (
                  <tr key={i}>
                    <td><input aria-label="Size" value={v.size} maxLength={20} onChange={(e) => setV(i, 'size', e.target.value)} /></td>
                    <td><input aria-label="Colour" value={v.colour} maxLength={30} onChange={(e) => setV(i, 'colour', e.target.value)} /></td>
                    <td><input aria-label="MRP" inputMode="decimal" value={v.mrp} onChange={(e) => setV(i, 'mrp', e.target.value)} /></td>
                    <td><input aria-label="Price" inputMode="decimal" value={v.price} onChange={(e) => setV(i, 'price', e.target.value)} /></td>
                    <td><input aria-label="Cost" inputMode="decimal" value={v.cost} onChange={(e) => setV(i, 'cost', e.target.value)} /></td>
                    <td><input aria-label="Barcode" placeholder="Auto" value={v.barcode} maxLength={32} onChange={(e) => setV(i, 'barcode', e.target.value)} /></td>
                    <td><input aria-label="Reorder level" inputMode="numeric" value={v.reorder} onChange={(e) => setV(i, 'reorder', e.target.value.replace(/\D/g, ''))} /></td>
                    <td><button type="button" className="icon-btn" aria-label="Remove row" onClick={() => setVariants(variants.filter((_, j) => j !== i))}>×</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      <Alert>{error}</Alert>
      <div className="form-actions">
        <Button type="submit" busy={busy}>
          Save product
        </Button>
      </div>
    </form>
  );
}

export function ProductDetailPage() {
  const { id } = useParams();
  const { stores, canManage } = useSession();
  const { data, error, loading, reload } = useLoad(() => get(`/products/${id}`), [id]);
  const [editing, setEditing] = useState<any | null>(null);
  const [adding, setAdding] = useState(false);
  const toggle = useAction();
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const p = data!.product;
  const code = (sid: string) => stores.find((s) => s.id === sid)?.code ?? '?';

  return (
    <div>
      <PageHead title={p.name}>
        {canManage ? (
          <>
            <Link className="btn btn-secondary" to={`/labels?product=${p.id}`}>
              Print labels
            </Link>
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Add size / colour
            </Button>
            <Button
              variant={p.active ? 'danger' : 'secondary'}
              busy={toggle.busy}
              onClick={() => void toggle.run(async () => { await patch(`/products/${p.id}`, { active: !p.active }); await reload(); })}
            >
              {p.active ? 'Stop selling' : 'Sell again'}
            </Button>
          </>
        ) : null}
      </PageHead>
      <Alert>{toggle.error}</Alert>
      {!p.active ? <Alert kind="warn">This product is switched off and cannot be billed.</Alert> : null}
      <p className="muted">
        {[p.brand, p.category, p.hsn && `HSN ${p.hsn}`, p.gstMode === 'apparel' ? 'GST 5% / 18% by price' : `GST ${rate(p.gstRateBp)}`].filter(Boolean).join(' · ')}
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Size / colour</th>
              <th>SKU</th>
              <th>Barcode</th>
              <th className="num">MRP</th>
              <th className="num">Price</th>
              {canManage ? <th className="num">Cost</th> : null}
              <th>Stock</th>
              {canManage ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {p.variants.map((v: any) => (
              <tr key={v.id} className={v.active ? '' : 'inactive'}>
                <td>{variantLabel(v) || '–'}</td>
                <td>{v.sku}</td>
                <td className="mono">{v.barcode}</td>
                <td className="num">{money(v.mrpPaise)}</td>
                <td className="num">{money(v.pricePaise)}</td>
                {canManage ? <td className="num">{money(v.costPaise)}</td> : null}
                <td className="small">{v.stock.length ? v.stock.map((s: any) => `${code(s.storeId)}: ${s.qty}`).join(' · ') : '0'}</td>
                {canManage ? (
                  <td>
                    <button className="link" onClick={() => setEditing(v)}>
                      Edit
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing ? <VariantModal productId={p.id} variant={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} /> : null}
      {adding ? <VariantModal productId={p.id} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void reload(); }} /> : null}
    </div>
  );
}

function VariantModal({ productId, variant, onClose, onSaved }: { productId: string; variant?: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    size: variant?.size ?? '',
    colour: variant?.colour ?? '',
    mrp: variant ? paiseToInput(variant.mrpPaise) : '',
    price: variant ? paiseToInput(variant.pricePaise) : '',
    cost: variant ? paiseToInput(variant.costPaise ?? 0) : '',
    reorder: String(variant?.reorderLevel ?? 2),
    barcode: '',
    active: variant?.active ?? true,
  });
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      const mrp = toPaise(f.mrp);
      const price = toPaise(f.price || f.mrp);
      const cost = toPaise(f.cost);
      if (mrp === null || price === null || cost === null) throw new Error('Check the amounts.');
      if (price > mrp) throw new Error('Selling price cannot be more than MRP.');
      const body = { size: f.size, colour: f.colour, mrpPaise: mrp, pricePaise: price, costPaise: cost, reorderLevel: Number(f.reorder) || 0 };
      if (variant) await patch(`/variants/${variant.id}`, { ...body, active: f.active });
      else await post(`/products/${productId}/variants`, { ...body, barcode: f.barcode.trim() || undefined });
      onSaved();
    });
  return (
    <Modal title={variant ? 'Edit size / colour' : 'Add size / colour'} onClose={onClose}>
      <div className="grid2">
        <Field label="Size" value={f.size} maxLength={20} onChange={(e) => setF({ ...f, size: e.target.value })} />
        <Field label="Colour" value={f.colour} maxLength={30} onChange={(e) => setF({ ...f, colour: e.target.value })} />
        <Field label="MRP ₹" inputMode="decimal" value={f.mrp} onChange={(e) => setF({ ...f, mrp: e.target.value })} />
        <Field label="Selling price ₹" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        <Field label="Cost price ₹" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />
        <Field label="Reorder at" inputMode="numeric" value={f.reorder} onChange={(e) => setF({ ...f, reorder: e.target.value.replace(/\D/g, '') })} hint="Shows as low stock at or below this" />
        {!variant ? <Field label="Barcode" placeholder="Auto" value={f.barcode} maxLength={32} onChange={(e) => setF({ ...f, barcode: e.target.value })} /> : null}
      </div>
      {variant ? (
        <label className="check">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Available for sale
        </label>
      ) : null}
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} onClick={save}>
          Save
        </Button>
      </div>
    </Modal>
  );
}
