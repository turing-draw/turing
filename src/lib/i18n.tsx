import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { applyDocumentLocale, readLocale, t, writeLocale, type Locale, type MessageKey, type MessageVars } from './i18n.mjs';

type I18n = { locale: Locale; setLocale: (locale: Locale) => void; t: (key: MessageKey, vars?: MessageVars) => string };
// SSR checks use the same provider without attempting a document side effect.
const useDocumentLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const I18nContext = createContext<I18n | null>(null);

export function I18nProvider({ children, initialLocale }: { children: React.ReactNode; initialLocale?: Locale | undefined }) {
  const [locale, updateLocale] = useState<Locale>(() => initialLocale ?? readLocale());
  const setLocale = useCallback((next: Locale) => {
    writeLocale(next);
    updateLocale(next);
  }, []);
  useDocumentLayoutEffect(() => { applyDocumentLocale(locale); }, [locale]);
  const value = useMemo(() => ({ locale, setLocale, t: (key: MessageKey, vars?: MessageVars) => t(locale, key, vars) }), [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT() {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useT requires I18nProvider');
  return value;
}
