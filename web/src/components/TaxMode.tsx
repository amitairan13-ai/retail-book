import { money } from '../format';
import { computeBill } from '../../../server/src/gst';

const example = (taxMode: 'incl' | 'excl') =>
  computeBill([{ qty: 1, unit: 'pc', ratePaise: 100_000, discountBp: 500, gstRateBp: 500 }], { registered: true, taxMode });

/** The one-time choice of how GST shows on bills, with the spec's ₹1,000 kurti example worked out live. */
export function TaxModeChooser({ value, onChange }: { value: 'incl' | 'excl'; onChange: (v: 'incl' | 'excl') => void }) {
  const incl = example('incl');
  const excl = example('excl');
  return (
    <div className="taxmode" role="radiogroup" aria-label="How GST shows on your bills">
      <label className={`taxmode-card ${value === 'incl' ? 'on' : ''}`}>
        <input type="radio" name="taxmode" checked={value === 'incl'} onChange={() => onChange('incl')} />
        <strong>Price includes GST</strong>
        <span className="muted small">The tag price is the final price. GST is worked out inside the bill.</span>
        <dl className="totals small">
          <dt>Price on tag (GST included)</dt>
          <dd>{money(incl.gross)}</dd>
          <dt>Discount 5%</dt>
          <dd>−{money(incl.discount)}</dd>
          <dt>Of which GST 5%</dt>
          <dd>{money(incl.gst)}</dd>
          <dt className="grand">Customer pays</dt>
          <dd className="grand">{money(incl.total)}</dd>
        </dl>
      </label>
      <label className={`taxmode-card ${value === 'excl' ? 'on' : ''}`}>
        <input type="radio" name="taxmode" checked={value === 'excl'} onChange={() => onChange('excl')} />
        <strong>Add GST after the net amount</strong>
        <span className="muted small">The tag price is before tax. Discount comes off first, then GST is added at the bottom.</span>
        <dl className="totals small">
          <dt>Price on tag</dt>
          <dd>{money(excl.gross)}</dd>
          <dt>Discount 5%</dt>
          <dd>−{money(excl.discount)}</dd>
          <dt>Net amount</dt>
          <dd>{money(excl.amount)}</dd>
          <dt>GST 5% added</dt>
          <dd>+{money(excl.gst)}</dd>
          <dt className="grand">Customer pays</dt>
          <dd className="grand">{money(excl.total)}</dd>
        </dl>
      </label>
    </div>
  );
}
