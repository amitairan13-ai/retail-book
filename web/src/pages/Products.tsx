import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, patch, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { bpToPct, money, paiseToInput, qtyText, rate, toPaise, unitName, variantLabel, type Unit } from '../format';
import { pctToBp } from '../../../server/src/gst';
import { QrCode } from '../components/QrCode';

const GST_RATES = [0, 500, 1200, 1800, 300, 2800];

export function ProductsPage() {
  const { storeId, canManage, isOwner } = useSession();
  const demo = useAction();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/products${qs({ q: dq, page, pageSize: 30, storeId })}`), [dq, page, storeId]);

  return (
    <div>
      <PageHead title="Items & stock">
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
        dq ? (
          <Empty>Nothing matches that search.</Empty>
        ) : (
          <div className="empty empty-big">
            <strong>No items yet</strong>
            <span className="muted">Enter a supplier bill under Purchases → New purchase, or add an item here.</span>
            {isOwner ? (
              <>
                <span className="muted">Just testing? Load basic sample sarees, shirts, kurtis, fabric and more, with 5 test sale bills.</span>
                <Button busy={demo.busy} onClick={() => void demo.run(async () => { await post('/demo/load-items', { storeId }); await reload(); })}>
                  Load demo items
                </Button>
                <Alert>{demo.error}</Alert>
              </>
            ) : null}
          </div>
        )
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
                        <div className="muted small">{[p.unit === 'm' ? 'By metre' : '', p.brand, p.category, p.hsn && `HSN ${p.hsn}`, `GST ${rate(p.gstRateBp)}`].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="small">{p.variants.map((v: any) => variantLabel(v) || v.sku).join(', ')}</td>
                      <td className="num">{prices.length ? (lo === hi ? money(lo) : `${money(lo)} – ${money(hi)}`) : '–'}</td>
                      <td className="num">{qtyText(p.variants.reduce((a: number, v: any) => a + Number(v.stock), 0), p.unit)}</td>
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
  maxDisc: string;
}

/** Suppliers for the dropdown (owners and managers only). */
function useSuppliers() {
  const { canManage } = useSession();
  const { data } = useLoad(() => (canManage ? get('/suppliers') : Promise.resolve({ suppliers: [] })), [canManage]);
  return (data?.suppliers ?? []) as { id: string; name: string; gstRateBp: number; active: boolean }[];
}

export function NewProductPage() {
  const navigate = useNavigate();
  const { busy, error, setError, run } = useAction();
  const suppliers = useSuppliers();
  const [p, setP] = useState({ name: '', category: '', brand: '', hsn: '', gstRateBp: '500', unit: 'pc' as Unit, supplierId: '' });
  const [sizes, setSizes] = useState('S, M, L, XL');
  const [colours, setColours] = useState('');
  const [base, setBase] = useState({ mrp: '', price: '', cost: '', maxDisc: '' });
  const [variants, setVariants] = useState<VariantDraft[]>([]);

  const generate = () => {
    const ss = sizes.split(',').map((s) => s.trim()).filter(Boolean);
    const cs = colours.split(',').map((s) => s.trim()).filter(Boolean);
    const combos: VariantDraft[] = [];
    for (const s of ss.length ? ss : ['']) for (const c of cs.length ? cs : ['']) combos.push({ size: s, colour: c, mrp: base.mrp, price: base.price || base.mrp, cost: base.cost, barcode: '', reorder: '2', maxDisc: base.maxDisc });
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
        const maxDiscountBp = pctToBp(v.maxDisc);
        if (maxDiscountBp === null) throw new Error(`Row ${i + 1}: max discount must be 0 to 100%.`);
        return { size: v.size, colour: v.colour, mrpPaise: mrp, pricePaise: price, costPaise: cost, barcode: v.barcode.trim() || undefined, reorderLevel: Number(v.reorder) || 0, maxDiscountBp };
      });
      if (!/^\d{4,8}$/.test(p.hsn)) throw new Error('Enter the HSN code (4 to 8 digits).');
      const res = await post('/products', {
        product: { name: p.name, category: p.category, brand: p.brand, hsn: p.hsn, gstRateBp: Number(p.gstRateBp), unit: p.unit, supplierId: p.supplierId || null },
        variants: vs,
      });
      navigate(`/products/${res.product.id}?new=1`);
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
          <Field label="HSN code" value={p.hsn} onChange={(e) => setP({ ...p, hsn: e.target.value.replace(/\D/g, '') })} maxLength={8} required hint="Required. Readymade garments 61xx/62xx, fabric 50xx-55xx." />
          <Select label="How it's sold" value={p.unit} onChange={(e) => setP({ ...p, unit: e.target.value as Unit })}>
            <option value="pc">Per piece</option>
            <option value="m">By metre (fabric)</option>
          </Select>
          {suppliers.length ? (
            <Select
              label="Supplier"
              value={p.supplierId}
              onChange={(e) => {
                const sup = suppliers.find((x) => x.id === e.target.value);
                // GST comes from the supplier ledger; it can still be changed below for this item.
                setP({ ...p, supplierId: e.target.value, gstRateBp: sup ? String(sup.gstRateBp) : p.gstRateBp });
              }}
            >
              <option value="">No supplier</option>
              {suppliers.filter((x) => x.active).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · GST {rate(x.gstRateBp)}
                </option>
              ))}
            </Select>
          ) : null}
          <Select label="GST rate" value={p.gstRateBp} onChange={(e) => setP({ ...p, gstRateBp: e.target.value })}>
            {GST_RATES.map((r) => (
              <option key={r} value={r}>
                {rate(r)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="card">
        <h2>Sizes and colours</h2>
        <div className="grid2">
          <Field label="Sizes (comma separated)" value={sizes} onChange={(e) => setSizes(e.target.value)} hint="e.g. S, M, L, XL or 28, 30, 32" />
          <Field label="Colours (comma separated)" value={colours} onChange={(e) => setColours(e.target.value)} hint="Leave blank if only one colour" />
          <Field label={p.unit === 'm' ? 'MRP ₹ per metre' : 'MRP ₹'} value={base.mrp} inputMode="decimal" onChange={(e) => setBase({ ...base, mrp: e.target.value })} />
          <Field label={p.unit === 'm' ? 'Selling price ₹ per metre' : 'Selling price ₹'} value={base.price} inputMode="decimal" onChange={(e) => setBase({ ...base, price: e.target.value })} hint="Leave blank to sell at MRP" />
          <Field label="Cost price ₹" value={base.cost} inputMode="decimal" onChange={(e) => setBase({ ...base, cost: e.target.value })} hint="Only owners and managers see this" />
          <Field label="Max discount %" value={base.maxDisc} inputMode="decimal" onChange={(e) => setBase({ ...base, maxDisc: e.target.value })} hint="Billing starts each line at this discount" />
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
                  <th>Max disc %</th>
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
                    <td><input aria-label="Max discount %" inputMode="decimal" value={v.maxDisc} onChange={(e) => setV(i, 'maxDisc', e.target.value)} /></td>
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
  const [params] = useSearchParams();
  const isNew = params.get('new') === '1';
  const [editing, setEditing] = useState<any | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingItem, setEditingItem] = useState(false);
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
            <Button variant="secondary" onClick={() => setEditingItem(true)}>
              Edit item
            </Button>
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
        {[unitName[p.unit as Unit] ?? '', p.brand, p.category, p.hsn && `HSN ${p.hsn}`, `GST ${rate(p.gstRateBp)}`, p.supplierName && `Supplier ${p.supplierName}`].filter(Boolean).join(' · ')}
      </p>
      {isNew ? (
        <Alert kind="success">
          Item saved. Each size / colour below has its own barcode and QR code, ready to print and scan at billing.
        </Alert>
      ) : null}
      <SizeColourGrid product={p} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Size / colour</th>
              <th>SKU</th>
              <th>Barcode</th>
              <th className="num">MRP</th>
              <th className="num">Price{p.unit === 'm' ? ' /m' : ''}</th>
              <th className="num">Max disc</th>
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
                <td className="num">{v.pricePaise > 0 ? money(v.pricePaise) : <span className="badge">not set</span>}</td>
                <td className="num">{v.maxDiscountBp ? `${bpToPct(v.maxDiscountBp)}%` : '–'}</td>
                {canManage ? <td className="num">{money(v.costPaise)}</td> : null}
                <td className="small">{v.stock.length ? v.stock.map((s: any) => `${code(s.storeId)}: ${qtyText(s.qty, p.unit)}`).join(' · ') : '0'}</td>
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
      <div className={`card qr-card ${isNew ? 'qr-card-new' : ''}`} id="qr-codes">
        <div className="qr-card-head">
          <h2>QR codes</h2>
          <div className="row-actions">
            <Link className="btn btn-secondary" to={`/labels?product=${p.id}`} onClick={() => localStorage.setItem('rb.labelCode', 'qr')}>
              Print QR labels
            </Link>
          </div>
        </div>
        <p className="muted small">Scan with the billing camera button or a 2D (QR) scanner: it adds the item just like its barcode.</p>
        <div className="qr-grid">
          {p.variants
            .filter((v: any) => v.active && v.barcode)
            .map((v: any) => (
              <figure key={v.id} className="qr-tile">
                <QrCode value={v.barcode} size={112} label={`QR code for ${p.name} ${variantLabel(v)}`} />
                <figcaption>
                  <strong>{variantLabel(v) || p.name}</strong>
                  <span className="mono small">{v.barcode}</span>
                  <span className="small">{v.pricePaise > 0 ? `${money(v.pricePaise)}${p.unit === 'm' ? ' /m' : ''}` : 'price not set'}</span>
                </figcaption>
              </figure>
            ))}
        </div>
      </div>
      {editingItem ? <ItemModal product={p} onClose={() => setEditingItem(false)} onSaved={() => { setEditingItem(false); void reload(); }} /> : null}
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
    maxDisc: variant ? bpToPct(variant.maxDiscountBp ?? 0) : '',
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
      const maxDiscountBp = pctToBp(f.maxDisc);
      if (maxDiscountBp === null) throw new Error('Max discount must be between 0 and 100%.');
      const body = { size: f.size, colour: f.colour, mrpPaise: mrp, pricePaise: price, costPaise: cost, reorderLevel: Number(f.reorder) || 0, maxDiscountBp };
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
 <Field label="Max discount %" inputMode="decimal" value={f.maxDisc} onChange={(e) => setF({ ...f, maxDisc: e.target.value })} hint="Billing starts at this discount" />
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

function ItemModal({ product, onClose, onSaved }: { product: any; onClose: () => void; onSaved: () => void }) {
  const suppliers = useSuppliers();
  const [f, setF] = useState({
    name: product.name as string,
    hsn: product.hsn as string,
    category: product.category as string,
    brand: product.brand as string,
    gstRateBp: String(product.gstRateBp),
    supplierId: (product.supplierId ?? '') as string,
  });
  const { busy, error, run } = useAction();
  return (
    <Modal title="Edit item" onClose={onClose}>
      <div className="grid2">
        <Field label="Name" value={f.name} maxLength={160} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Field label="HSN code" value={f.hsn} maxLength={8} onChange={(e) => setF({ ...f, hsn: e.target.value.replace(/\D/g, '') })} />
        <Field label="Category" value={f.category} maxLength={60} onChange={(e) => setF({ ...f, category: e.target.value })} />
        <Field label="Brand" value={f.brand} maxLength={60} onChange={(e) => setF({ ...f, brand: e.target.value })} />
        <Select label="Supplier" value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}>
          <option value="">No supplier</option>
          {suppliers.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} · GST {rate(x.gstRateBp)}
            </option>
          ))}
        </Select>
        <Select label="GST rate for this item" value={f.gstRateBp} onChange={(e) => setF({ ...f, gstRateBp: e.target.value })}>
          {GST_RATES.map((r) => (
            <option key={r} value={r}>
              {rate(r)}
            </option>
          ))}
        </Select>
      </div>
      <p className="muted small">{unitName[product.unit as Unit]}. This is fixed once the item has stock or sales.</p>
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          onClick={() =>
            void run(async () => {
              if (!/^\d{4,8}$/.test(f.hsn)) throw new Error('Enter the HSN code (4 to 8 digits).');
              await patch(`/products/${product.id}`, { name: f.name, hsn: f.hsn, category: f.category, brand: f.brand, gstRateBp: Number(f.gstRateBp), supplierId: f.supplierId || null });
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

/** Stock at a glance: colours down, sizes across, for the store being worked on (all stores for the owner's total). */
function SizeColourGrid({ product: p }: { product: any }) {
  const { storeId, stores } = useSession();
  const [scope, setScope] = useState<'here' | 'all'>('here');
  const live = p.variants.filter((v: any) => v.active);
  const sizes: string[] = [...new Set<string>(live.map((v: any) => v.size || '–'))];
  const colours: string[] = [...new Set<string>(live.map((v: any) => v.colour || '–'))];
  if (live.length < 2 || (sizes.length < 2 && colours.length < 2)) return null;
  const qtyOf = (v: any) =>
    scope === 'all' ? v.stock.reduce((a: number, s: any) => a + s.qty, 0) : (v.stock.find((s: any) => s.storeId === storeId)?.qty ?? 0);
  const cell = (size: string, colour: string) => live.find((v: any) => (v.size || '–') === size && (v.colour || '–') === colour);
  const storeName = stores.find((s) => s.id === storeId)?.name ?? 'this store';
  return (
    <div className="card">
      <div className="grid-head">
        <h2>Stock by size and colour</h2>
        {stores.filter((s) => s.active).length > 1 ? (
          <div className="seg" role="group" aria-label="Which stores">
            <button type="button" className={scope === 'here' ? 'on' : ''} aria-pressed={scope === 'here'} onClick={() => setScope('here')}>
              {storeName}
            </button>
            <button type="button" className={scope === 'all' ? 'on' : ''} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
              All stores
            </button>
          </div>
        ) : null}
      </div>
      <div className="table-wrap">
        <table className="size-grid" aria-label="Stock by size and colour">
          <thead>
            <tr>
              <th>Colour \ Size</th>
              {sizes.map((z) => (
                <th key={z} className="num">
                  {z}
                </th>
              ))}
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {colours.map((c) => {
              const row = sizes.map((z) => cell(z, c));
              const total = row.reduce((a, v) => a + (v ? qtyOf(v) : 0), 0);
              return (
                <tr key={c}>
                  <th scope="row">{c}</th>
                  {row.map((v, i) => {
                    const q = v ? qtyOf(v) : null;
                    return (
                      <td key={i} className={`num ${q === null ? 'muted' : q <= 0 ? 'warn-text' : ''}`}>
                        {q === null ? '·' : qtyText(q, p.unit)}
                      </td>
                    );
                  })}
                  <td className="num">
                    <strong>{qtyText(total, p.unit)}</strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
