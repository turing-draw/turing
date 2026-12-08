import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../lib/i18n.tsx";
import type { MessageKey } from "../lib/i18n.mjs";
import { buildSearchIndex, searchLessonIndex, type SearchItem, type SearchItemKind } from "../lib/lessonSearch.mjs";
import type { Lesson } from "../lib/types";

const KIND_KEY: Record<SearchItemKind, MessageKey> = {
  step: "searchKindStep",
  point: "searchKindPoint",
  term: "searchKindTerm",
  node: "searchKindNode",
};

export function SearchPalette({ lesson, onSelect, onClose }: {
  lesson: Lesson;
  onSelect: (item: SearchItem) => void;
  onClose: (restoreFocus?: boolean) => void;
}) {
  const { locale, t } = useT();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const index = useMemo(() => buildSearchIndex(lesson, locale), [lesson, locale]);
  const results = useMemo(() => searchLessonIndex(index, query, 40), [index, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, lesson]);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  // 适配移动端软键盘：按 visualViewport 限制弹层高度和顶部偏移，避免被键盘遮挡。
  React.useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const syncViewport = () => {
      const vp = window.visualViewport;
      const top = vp?.offsetTop ?? 0;
      const height = vp?.height ?? window.innerHeight;
      const pad = Math.min(72, Math.max(12, Math.round(height * 0.1)));
      dialog.style.marginTop = `${Math.round(top + pad)}px`;
      dialog.style.maxHeight = `${Math.max(180, Math.round(height - pad - 16))}px`;
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);
    window.visualViewport?.addEventListener("resize", syncViewport);
    window.visualViewport?.addEventListener("scroll", syncViewport);
    return () => {
      window.removeEventListener("resize", syncViewport);
      window.visualViewport?.removeEventListener("resize", syncViewport);
      window.visualViewport?.removeEventListener("scroll", syncViewport);
    };
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const activeEl = list.querySelector<HTMLElement>(`#dl-search-opt-${activeIndex}`);
    if (!activeEl) return;
    const lr = list.getBoundingClientRect();
    const ar = activeEl.getBoundingClientRect();
    if (ar.top < lr.top) list.scrollTop -= lr.top - ar.top + 4;
    else if (ar.bottom > lr.bottom) list.scrollTop += ar.bottom - lr.bottom + 4;
  }, [activeIndex, results]);

  const clampedIndex = results.length ? Math.min(activeIndex, results.length - 1) : -1;
  const activeId = clampedIndex >= 0 ? `dl-search-opt-${clampedIndex}` : undefined;

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length) setActiveIndex(prev => (prev + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length) setActiveIndex(prev => (prev - 1 + results.length) % results.length);
      return;
    }
    if (event.key === "Home") {
      if (results.length && !query) { event.preventDefault(); setActiveIndex(0); }
      return;
    }
    if (event.key === "End") {
      if (results.length && !query) { event.preventDefault(); setActiveIndex(results.length - 1); }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const chosen = clampedIndex >= 0 ? results[clampedIndex] : null;
      if (chosen) onSelect(chosen);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  };

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const focusables = [inputRef.current, closeBtnRef.current].filter((el): el is HTMLInputElement | HTMLButtonElement => !!el);
    if (!focusables.length) return;
    event.preventDefault();
    const at = focusables.indexOf(document.activeElement as HTMLInputElement | HTMLButtonElement);
    const next = event.shiftKey ? (at <= 0 ? focusables.length - 1 : at - 1) : (at + 1) % focusables.length;
    focusables[next].focus({ preventScroll: true });
  };

  return createPortal(
    <div className="dl-search-mask" onPointerDown={event => {
      if (event.target === event.currentTarget) onClose(true);
    }}>
      <div ref={dialogRef} id="dl-search-dialog" className="dl-search-dialog dl-float" role="dialog" aria-modal="true" aria-label={t("searchExplanation")} onKeyDown={onDialogKeyDown}>
        <div className="dl-search-head">
          <svg className="dl-search-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="7" cy="7" r="4.8" />
            <path d="M10.7 10.7 14 14" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            inputMode="search"
            className="dl-search-input"
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            role="combobox"
            aria-expanded={true}
            aria-controls="dl-search-listbox"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-label={t("searchExplanation")}
            placeholder={t("searchPlaceholder")}
            spellCheck={false}
            autoComplete="off"
          />
          <button
            ref={closeBtnRef}
            type="button"
            className="dl-search-close"
            aria-label={query ? t("clearSearch") : t("closeEsc")}
            onClick={() => {
              if (query) { setQuery(""); inputRef.current?.focus({ preventScroll: true }); }
              else onClose(true);
            }}
          >×</button>
        </div>
        <div ref={listRef} id="dl-search-listbox" className="dl-search-list" role="listbox" aria-label={t("searchResults")}>
          {results.length === 0 ? (
            <div className="dl-search-empty" role="status">{t("searchEmpty")}</div>
          ) : results.map((item, idx) => {
            const active = idx === clampedIndex;
            return (
              <button
                key={item.id}
                id={`dl-search-opt-${idx}`}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={active}
                className={`dl-search-item${active ? " on" : ""}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => onSelect(item)}
              >
                <span className={`dl-search-kind k-${item.kind}`}>{t(KIND_KEY[item.kind])}</span>
                <span className="dl-search-main">
                  <span className="dl-search-title">{item.title}</span>
                  {item.subtitle && <span className="dl-search-sub">{item.subtitle}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
