import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import JsBarcode from 'jsbarcode';
import { get, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, PageHead, useDebounced, useLoad } from '../components/ui';
import { money, qtyText, variantLabel } from '../format';
import { QrCode } from '../components/QrCode';

type Layout = 'roll' | 'a4';
/** What goes on the label: a 1D barcode, a QR code, or both. */
type CodeKind = 'barcode' | 'qr' | 'both';

function Barcode({ value, compact }: { value: string; compact: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    try {
      // Code 128 set B, as the spec asks: every scanner reads it, and our barcodes are numeric.
      JsBarcode(ref.current, value, { format: 'CODE128B', height: compact ? 28 : 36, width: compact ? 1.2 : 1.4, fontSize: compact ? 10 : 11, margin: 0, displayValue: true });
      setBad(false);
    } catch {
      setBad(true);
    }
  }, [value, compact]);
  return bad ? <span className="warn-text">Cannot draw {value}</span> : <svg ref={ref} role="img" aria-label={`Barcode ${value}`} />;
}

interface LabelItem {
  id: string;
  productName: string;
  size?: string;
  colour?: string;
  variant?: string;
  barcode: string;
  unit: 'pc' | 'm';
  pricePaise: number;
  mrpPaise: number;
  stockHere: number;
  suggested: number;
}

/** One label per piece; one label per fabric roll (a metre line is one roll). */
const suggestedCount = (unit: 'pc' | 'm', qty: number) => (unit === 'm' ? (qty > 0 ? 1 : 0) : Math.max(0, qty));

export function LabelsPage() {
  const { me, storeId } = useSession();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 300);
  const productId = params.get('product');
  const purchaseId = params.get('purchase');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<Record<string, LabelItem>>({});
  const [layout, setLayout] = useState<Layout>(() => (localStorage.getItem('rb.labelLayout') === 'a4' ? 'a4' : 'roll'));
  const [kind, setKind] = useState<CodeKind>(() => {
    const k = localStorage.getItem('rb.labelCode');
    return k === 'qr' || k === 'both' ? k : 'barcode';
  });
  const chooseKind = (k: CodeKind) => {
    localStorage.setItem('rb.labelCode', k);
    setKind(k);
  };
  const taxMode = me?.org.taxMode === 'excl' ? 'excl' : 'incl';

  const { data, error, reload } = useLoad(async (): Promise<LabelItem[]> => {
    if (purchaseId && !dq) {
      const r = await get(`/purchase-bills/${purchaseId}`);
      const byVariant = new Map<string, LabelItem>();
      for (const l of r.purchase.lines) {
        const prev = byVariant.get(l.variantId);
        const n = suggestedCount(l.unit, l.qty);
        if (prev) prev.suggested += n;
        else byVariant.set(l.variantId, { id: l.variantId, productName: l.name, variant: l.variant, barcode: l.barcode, unit: l.unit, pricePaise: l.pricePaise, mrpPaise: l.mrpPaise, stockHere: l.qty, suggested: n });
      }
      return [...byVariant.values()];
    }
    if (productId && !dq) {
      const r = await get(`/products/${productId}`);
      return r.product.variants.map((v: any) => {
        const stockHere = v.stock.find((s: any) => s.storeId === storeId)?.qty ?? 0;
        return { ...v, productName: r.product.name, unit: r.product.unit ?? 'pc', stockHere, suggested: suggestedCount(r.product.unit ?? 'pc', stockHere) };
      });
    }
    if (dq.trim().length < 2) return [];
    const r = await get(`/variants/search${qs({ q: dq.trim(), storeId })}`);
    return r.variants.map((v: any) => ({ ...v, unit: v.unit ?? 'pc', stockHere: v.stock, suggested: suggestedCount(v.unit ?? 'pc', v.stock) }));
  }, [productId, purchaseId, dq, storeId]);

  // Coming from a purchase: fill the counts straight away (one per piece, one per roll).
  const filledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!purchaseId || dq || !data || filledFor.current === purchaseId) return;
    filledFor.current = purchaseId;
    setCounts(Object.fromEntries(data.map((v) => [v.id, Math.min(500, v.suggested)])));
    setPicked(Object.fromEntries(data.map((v) => [v.id, v])));
  }, [purchaseId, dq, data]);

  const setCount = (v: LabelItem, n: number) => {
    setCounts((c) => ({ ...c, [v.id]: n }));
    setPicked((p) => ({ ...p, [v.id]: v }));
  };
  const labels = Object.entries(counts).flatMap(([id, n]) => (picked[id] ? Array.from({ length: Math.min(n, 500) }, () => picked[id]!) : []));
  const unpriced = labels.some((v) => !v.pricePaise);
  const chooseLayout = (l: Layout) => {
    localStorage.setItem('rb.labelLayout', l);
    setLayout(l);
  };
  const name = (v: LabelItem) => `${v.productName} ${v.variant ?? variantLabel(v)}`.trim();
  const priceText = (v: LabelItem) => {
    const p = v.pricePaise || v.mrpPaise;
    if (!p) return 'Price not set';
    const per = v.unit === 'm' ? ' /m' : '';
    return taxMode === 'incl' ? `MRP ${money(Math.max(p, v.mrpPaise || 0))}${per}` : `${money(p)}${per} + GST`;
  };

  return (
    <div>
      {layout === 'roll' ? <style>{'@media print { @page { size: 50mm 25mm; margin: 0; } }'}</style> : null}
      <PageHead title="Print labels (barcode / QR)">
        <Button disabled={!labels.length} onClick={() => window.print()}>
          Print {labels.length} labels
        </Button>
      </PageHead>
      <div className="no-print">
        <div className="filters">
          <input aria-label="Search items" placeholder="Search items to label" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg" role="group" aria-label="Label paper">
            <button type="button" className={layout === 'roll' ? 'on' : ''} aria-pressed={layout === 'roll'} onClick={() => chooseLayout('roll')}>
              Label roll 50×25 mm
            </button>
            <button type="button" className={layout === 'a4' ? 'on' : ''} aria-pressed={layout === 'a4'} onClick={() => chooseLayout('a4')}>
              A4 sheet
            </button>
          </div>
          <div className="seg" role="group" aria-label="Code on the label">
            {(
              [
                ['barcode', 'Barcode'],
                ['qr', 'QR code'],
                ['both', 'Both'],
              ] as const
            ).map(([k, t]) => (
              <button key={k} type="button" className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => chooseKind(k)}>
                {t}
              </button>
            ))}
          </div>
        </div>
        <Alert onRetry={reload}>{error}</Alert>
        {unpriced ? <Alert kind="warn">Some items have no selling price yet. Set it first so the label shows the price.</Alert> : null}
        {data && data.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Barcode</th>
                  <th className="num">{purchaseId && !dq ? 'Received' : 'Stock here'}</th>
                  <th className="num">Labels</th>
                </tr>
              </thead>
              <tbody>
                {data.map((v) => (
                  <tr key={v.id}>
                    <td>
                      {v.productName} <span className="muted">{v.variant ?? variantLabel(v)}</span>
                      {v.unit === 'm' ? <div className="muted small">Fabric: one label per roll</div> : null}
                    </td>
                    <td className="mono">{v.barcode}</td>
                    <td className="num">{qtyText(Number(v.stockHere) || 0, v.unit)}</td>
                    <td className="num">
                      <input className="money-input" aria-label={`Labels for ${name(v)}`} inputMode="numeric" value={counts[v.id] ?? ''} placeholder="0" onChange={(e) => setCount(v, Math.min(500, Number(e.target.value.replace(/\D/g, '')) || 0))} />
                      <button className="link" onClick={() => setCount(v, Math.min(500, v.suggested))}>
                        {v.unit === 'm' ? '= 1 roll' : purchaseId && !dq ? '= received' : '= stock'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Search for items, then enter how many labels you need.</Empty>
        )}
        <p className="muted">
          {layout === 'roll'
            ? 'Prints one 50×25 mm label per page for thermal label printers. Set the printer paper to 50×25 mm and scale to 100%.'
            : 'Prints on A4 in a 3-column grid. Use the printer\'s "actual size" setting.'}{' '}
          QR codes hold the same number as the barcode: a phone camera or a 2D (QR) scanner reads them at billing. A basic 1D scanner reads only the barcode.
        </p>
      </div>
      <div className={`labels print-only-area ${layout === 'roll' ? 'labels-roll' : ''}`}>
        {labels.map((v, i) => (
          <div className="label" key={i}>
            <div className="label-shop">{me?.org.name}</div>
            <div className="label-name">{name(v)}</div>
            {kind === 'barcode' ? (
              <Barcode value={v.barcode} compact={layout === 'roll'} />
            ) : (
              <div className="label-codes">
                <QrCode value={v.barcode} size={layout === 'roll' ? 52 : 64} />
                {kind === 'both' ? <Barcode value={v.barcode} compact /> : <span className="label-code-text">{v.barcode}</span>}
              </div>
            )}
            <div className="label-price">
              {priceText(v)} {taxMode === 'incl' && (v.pricePaise || v.mrpPaise) ? <span className="small">(incl. of all taxes)</span> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
