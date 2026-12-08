import React from "react";
import { createPortal } from "react-dom";
import { useT } from "../lib/i18n.tsx";
import type { GlossaryEntry } from "../lib/types";

export interface OpenTermAnchor {
  id: string;
  anchor: HTMLElement;
}

export function GlossaryPopover({ term, entry, compact, popoverRef, markScrollMore, onClose, children }: {
  term: OpenTermAnchor;
  entry: GlossaryEntry;
  compact: boolean;
  popoverRef: React.RefObject<HTMLDivElement>;
  markScrollMore: (el: HTMLElement | null) => void;
  onClose: (restoreFocus?: boolean) => void;
  children: React.ReactNode;
}) {
  const { t } = useT();
  React.useLayoutEffect(() => {
    const box = popoverRef.current;
    if (!box) return;
    const position = () => {
      if (!term.anchor.isConnected) { onClose(); return; }
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight;
      const margin = 12, gap = 10;
      box.style.maxWidth = `${Math.max(0, width - 2 * margin)}px`;
      box.style.maxHeight = `${Math.max(0, Math.min(440, height - 2 * margin, compact ? height * 0.6 : height))}px`;
      const anchor = term.anchor.getBoundingClientRect();
      const card = term.anchor.closest(".dl-pr-card, .dl-pop, .dl-toc")?.getBoundingClientRect();
      const w = box.offsetWidth, h = box.offsetHeight;
      const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, Math.max(min, max)));
      const preferLeft = (card?.left ?? anchor.left) - w - gap;
      const preferRight = (card?.right ?? anchor.right) + gap;
      const x = compact ? left + (width - w) / 2
        : preferLeft >= left + margin ? preferLeft
          : preferRight + w <= left + width - margin ? preferRight : anchor.left;
      const y = compact ? top + height - h - margin : anchor.top;
      const bx = clamp(x, left + margin, left + width - w - margin), by = clamp(y, top + margin, top + height - h - margin);
      box.style.left = `${bx}px`;
      box.style.top = `${by}px`;
      // 尾巴（与讲解弹框同款）：浮层在讲解卡左/右侧时指向术语所在行；手机底部浮层和回退位置不画尾巴。
      const side = compact ? "none" : bx + w <= (card?.left ?? anchor.left) ? "left" : bx >= (card?.right ?? anchor.right) ? "right" : "none";
      box.dataset.side = side;
      box.style.setProperty("--tail", `${Math.round(clamp(anchor.top + anchor.height / 2 - by, 18, h - 18))}px`);
      markScrollMore(box.querySelector<HTMLElement>(".dl-term-body"));
    };
    const body = box.querySelector<HTMLElement>(".dl-term-body");
    if (body) body.scrollTop = 0;
    position();
    // 没有关闭按钮（11-11 09:35）：焦点落在浮层本身，Esc / 点外面关闭。
    box.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(box); observer.observe(term.anchor);
    window.addEventListener("resize", position);
    // 浮层自己的正文滚动不会移动锚点：只更新底部渐隐，不重新定位。
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && box.contains(event.target)) { markScrollMore(box.querySelector<HTMLElement>(".dl-term-body")); return; }
      position();
    };
    window.addEventListener("scroll", onScroll, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", onScroll, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [term, compact, onClose, popoverRef, markScrollMore]);
  return createPortal(
    <div ref={popoverRef} className="dl-term-popover dl-float" data-side="none" role="dialog" tabIndex={-1} aria-label={t("definitionTitle", { title: entry.title })}>
      <div className="dl-term-head">
        <div><div className="dl-term-label">{t("definition")}</div><h2 className="dl-term-title">{entry.title}</h2></div>
      </div>
      <div className="dl-term-body step-card-narration" onScroll={event => markScrollMore(event.currentTarget)}>{children}</div>
    </div>, document.body,
  );
}
