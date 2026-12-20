import { useEffect, useState } from 'react';
import { ApiError, get, qs } from '../api';
import { errorText, useDebounced } from './ui';
import { money, variantLabel } from '../format';

/** Search box that returns an item (variant) when picked. Enter on an exact barcode picks it at once. */
export function ItemPicker({ storeId, onPick, placeholder = 'Scan or search an item' }: { storeId: string | null; onPick: (v: any) => void; placeholder?: string }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const dq = useDebounced(q, 250);
  useEffect(() => {
    let live = true;
    if (dq.trim().length < 2) {
      setResults([]);
      return;
    }
    get(`/variants/search${qs({ q: dq.trim(), storeId })}`)
      .then((r) => live && setResults(r.variants))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [dq, storeId]);
  const pick = (v: any) => {
    onPick(v);
    setQ('');
    setResults([]);
    setMsg(null);
  };
  return (
    <div className="search-box">
      <input
        aria-label="Find item"
        placeholder={placeholder}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const code = q.trim();
          if (!code) return;
          try {
            const r = await get(`/variants/lookup${qs({ code, storeId })}`);
            pick(r.variant);
          } catch (err) {
            setMsg(err instanceof ApiError && err.status === 404 ? `No item with barcode ${code}. Pick from the list instead.` : errorText(err));
          }
        }}
      />
      {msg ? <div className="field-error">{msg}</div> : null}
      {results.length ? (
        <ul className="search-results">
          {results.map((v) => (
            <li key={v.id}>
              <button type="button" onClick={() => pick(v)}>
                <span>
                  <strong>{v.productName}</strong> {variantLabel(v)} <span className="muted">{v.sku}</span>
                </span>
                <span>
                  {money(v.pricePaise)} <span className="muted">· {v.stock} in stock</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
