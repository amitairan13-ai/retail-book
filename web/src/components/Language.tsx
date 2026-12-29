import { useEffect, useState } from 'react';
import { LANGS, onChange, saved, setLanguage } from '../i18n.js';

/** Language of the screens on this device. Bills and saved data are not affected. */
export function LanguagePicker() {
  const [lang, setLang] = useState<string>(saved);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const off = onChange(() => setLang(saved()));
    return () => {
      off();
    };
  }, []);
  const pick = async (code: string) => {
    setLang(code);
    const ok = await setLanguage(code);
    setFailed(!ok);
    if (!ok) setLang(saved());
  };
  return (
    <>
      <label className="lang-pick">
        <span aria-hidden="true">🌐</span>
        <select aria-label="Language" value={lang} onChange={(e) => void pick(e.target.value)}>
          {LANGS.map(([code, name]) => (
            <option key={code} value={code} lang={code} translate="no">
              {name}
            </option>
          ))}
        </select>
      </label>
      {failed ? (
        <span className="small danger-text" role="alert">
          Could not load this language. Check your internet and try again.
        </span>
      ) : null}
    </>
  );
}
