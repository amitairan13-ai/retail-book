import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import JsBarcode from 'jsbarcode';
import { get, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, PageHead, useDebounced, useLoad } from '../components/ui';
import { money, variantLabel } from '../format';

function Barcode({ value }: { value: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    try {
      JsBarcode(ref.current, value, { format: 'CODE128', height: 36, width: 1.4, fontSize: 11, margin: 0, displayValue: true });
      setBad(false);
    } catch {
      setBad(true);
    }
  }, [value]);
  return bad ? <span className="warn-text">Cannot draw {value}</span> : <svg ref={ref} role="img" aria-label={`Barcode ${value}`} />;
}

export function LabelsPage() {
  const { me, storeId } = useSession();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 300);
  const productId = params.get('product');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<Record<string, any>>({});

  const { data, error, reload } = useLoad(async () => {
    if (productId && !dq) {
      const r = await get(`/products/${productId}`);
      return r.product.variants.map((v: any) => ({ ...v, productName: r.product.name, stockHere: v.stock.find((s: any) => s.storeId === storeId)?.qty ?? 0 }));
    }
    if (dq.trim().length < 2) return [];
    const r = await get(`/variants/search${qs({ q: dq.trim(), storeId })}`);
    return r.variants.map((v: any) => ({ ...v, stockHere: v.stock }));
  }, [productId, dq, storeId]);

  const setCount = (v: any, n: number) => {
    setCounts({ ...counts, [v.id]: n });
    setPicked({ ...picked, [v.id]: v });
  };
  const labels = Object.entries(counts).flatMap(([id, n]) => Array.from({ length: Math.min(n, 500) }, () => picked[id]));

  return (
    <div>
      <PageHead title="Print barcode labels">
        <Button disabled={!labels.length} onClick={() => window.print()}>
          Print {labels.length} labels
        </Button>
      </PageHead>
      <div className="no-print">
        <div className="filters">
          <input aria-label="Search items" placeholder="Search items to label" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Alert onRetry={reload}>{error}</Alert>
        {data && data.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Barcode</th>
                  <th className="num">Stock here</th>
                  <th className="num">Labels</th>
                </tr>
              </thead>
              <tbody>
                {data.map((v: any) => (
                  <tr key={v.id}>
                    <td>
                      {v.productName} <span className="muted">{variantLabel(v)}</span>
                    </td>
                    <td className="mono">{v.barcode}</td>
                    <td className="num">{v.stockHere}</td>
                    <td className="num">
                      <input className="money-input" aria-label={`Labels for ${v.productName} ${variantLabel(v)}`} inputMode="numeric" value={counts[v.id] ?? ''} placeholder="0" onChange={(e) => setCount(v, Math.min(500, Number(e.target.value.replace(/\D/g, '')) || 0))} />
                      <button className="link" onClick={() => setCount(v, Math.max(0, Number(v.stockHere) || 0))}>
                        = stock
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
        <p className="muted">Labels print on A4 in a 3-column grid. Use the printer's "actual size" setting.</p>
      </div>
      <div className="labels print-only-area">
        {labels.map((v, i) => (
          <div className="label" key={i}>
            <div className="label-shop">{me?.org.name}</div>
            <div className="label-name">
              {v.productName} {variantLabel(v)}
            </div>
            <Barcode value={v.barcode} />
            <div className="label-price">MRP {money(v.mrpPaise)} <span className="small">(incl. of all taxes)</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}
