import * as Icons from "./icons";
import { Link } from "@tanstack/react-router";
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ChangeEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

// -------------------------------------------------------------------- Menus

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  /** A link instead of an action; opens like any other link. */
  to?: string;
  /** A keyboard hint shown on the right, like "A" or "Del". */
  hint?: string;
  /** A second line under the label, for choices that need explaining. */
  description?: string;
  /** Shows a check: the current value of a choice menu. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Draws a divider above this item. */
  divider?: boolean;
}

const floatCard = "rounded-xl border border-line-strong bg-raised shadow-[var(--shadow-float)]";

/** Keeps a floating box inside the window, flipping it up or left when it would run off. */
function useClamp(ref: React.RefObject<HTMLElement | null>, x: number, y: number, anchorH = 0, originX = x, anchor?: DOMRect, alongside = false) {
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const { offsetWidth: width, offsetHeight: height } = el;
      if (anchor) {
        const gap = 6;
        const minTop = Math.max(8, parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h")) || 0);
        const maxLeft = window.innerWidth - width - 8;
        const maxTop = window.innerHeight - height - 8;
        const right = anchor.right + gap;
        const before = anchor.left - gap - width;
        const lateral = alongside && (right <= maxLeft || before >= 8);
        const left = lateral ? (right <= maxLeft ? right : before) : Math.max(8, Math.min(x, maxLeft));
        const center = anchor.top + anchor.height / 2;
        const below = anchor.bottom + gap;
        const above = anchor.top - gap - height;
        const flip = below > maxTop && (above >= minTop || anchor.top - minTop > window.innerHeight - anchor.bottom);
        const top = Math.max(minTop, Math.min(maxTop, lateral ? center - height / 2 : flip ? above : below));
        const ox = Math.max(0, Math.min(width, anchor.left + anchor.width / 2 - left));
        const oy = Math.max(0, Math.min(height, center - top));
        el.style.transformOrigin = ox + "px " + oy + "px";
        setPos({ left, top });
        return;
      }
      const left = Math.max(8, Math.min(x, window.innerWidth - width - 8));
      const top = y + height + 8 > window.innerHeight ? Math.max(8, y - height - anchorH - 8) : y;
      el.style.transformOrigin = Math.max(0, Math.min(width, originX - left)) + "px " + (top < y ? "bottom" : "top");
      setPos({ left, top });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [ref, x, y, anchorH, originX, anchor, alongside]);
  return pos;
}

function MenuList({ items: all, title, x, y, anchorH, originX, onClose, width = 240, searchable }: { items: MenuItem[]; title?: string; x: number; y: number; anchorH?: number; originX?: number; onClose: () => void; width?: number; searchable?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const pos = useClamp(ref, x, y, anchorH, originX);
  // A long list gets a search box at the top; typing narrows it, Enter picks the first match.
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const items = needle ? all.filter((it) => it.label.toLowerCase().includes(needle) || it.description?.toLowerCase().includes(needle)) : all;

  useEffect(() => {
    const first =
      ref.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
      ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])');
    if (search.current) search.current.focus({ preventScroll: true });
    else first?.focus({ preventScroll: true });
    // Show the chosen item by scrolling the menu itself, never the page.
    const box = ref.current;
    if (first && box && first.offsetTop + first.offsetHeight > box.clientHeight) box.scrollTop = first.offsetTop - box.clientHeight / 2;
    const away = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // While a menu is open, only the menu scrolls: the page under it stays put, so the menu stays
    // beside its button. If something still scrolls (a scrollbar dragged), the menu closes rather
    // than float away from what opened it.
    const hold = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) e.preventDefault();
    };
    const scrolled = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("wheel", hold, { capture: true, passive: false });
    window.addEventListener("touchmove", hold, { capture: true, passive: false });
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("wheel", hold, true);
      window.removeEventListener("touchmove", hold, true);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const move = (e: ReactKeyboardEvent) => {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      all[(i + all.length) % all.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Tab") onClose();
    else if (e.target === search.current) {
      if (e.key !== "Enter") return;
      const it = items.find((x) => !x.disabled);
      if (!it) return;
      e.preventDefault();
      onClose();
      it.onSelect?.();
    } else if (/^[1-9]$/.test(e.key)) {
      // Numbered choices (a hint of "1", "2" …) are picked by their number, as in a model menu.
      const it = items.find((x) => x.hint === e.key && !x.disabled);
      if (!it) return;
      e.preventDefault();
      onClose();
      it.onSelect?.();
    }
  };

  const row =
    "flex w-full items-center gap-3 rounded-lg px-3 py-1.5 min-h-8 text-left text-[13px] no-underline transition-colors hover:bg-raised-2 focus:bg-raised-2 focus:outline-none";
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={title}
      onKeyDown={move}
      className={cx(floatCard, "float-in fixed z-[60] max-h-[min(360px,60vh)] overflow-y-auto overscroll-contain p-1")}
      style={{ left: pos.left, top: pos.top, width }}
    >
      {title ? <div className="truncate px-3 pt-2 pb-1 text-xs text-muted">{title}</div> : null}
      {searchable ? (
        <div className="sticky -top-1 z-10 -mx-1 -mt-1 mb-1 border-b border-line bg-raised px-2 pt-2 pb-1.5">
          <label className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] focus-within:border-accent-ink">
            <Icons.SearchIcon size={14} className="shrink-0 text-muted" />
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search choices"
              placeholder="Search"
              className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-muted"
            />
          </label>
        </div>
      ) : null}
      {searchable && items.length === 0 ? <div className="px-3 py-2 text-[13px] text-muted">No matches</div> : null}
      {items.map((it, i) => {
        const body = (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{it.label}</span>
              {it.description ? <span className="text-xs text-muted">{it.description}</span> : null}
            </span>
            {it.checked ? (
              <Icons.CheckIcon size={16} className="shrink-0 text-accent-ink" />
            ) : it.hint ? (
              <kbd className="shrink-0 font-mono text-[11px] text-muted">{it.hint}</kbd>
            ) : null}
          </>
        );
        const tone = it.danger ? "text-bad" : "text-ink";
        const role = it.checked === undefined ? "menuitem" : "menuitemradio";
        return (
          <div key={`${it.label}-${i}`}>
            {it.divider ? <div className="mx-1 my-1 h-px bg-line" role="separator" /> : null}
            {it.to && !it.disabled ? (
              <Link to={it.to} role={role} tabIndex={-1} onClick={onClose} className={cx(row, tone, "hover:text-ink")}>
                {body}
              </Link>
            ) : (
              <button
                type="button"
                role={role}
                tabIndex={-1}
                aria-checked={it.checked}
                aria-disabled={it.disabled || undefined}
                onClick={() => {
                  if (it.disabled) return;
                  onClose();
                  it.onSelect?.();
                }}
                className={cx(row, tone, it.disabled && "cursor-not-allowed opacity-50")}
              >
                {body}
              </button>
            )}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

/**
 * Right-click menus. Shortcuts only: every item must also live in a visible "⋯" menu or the
 * detail view. The same menu opens from the keyboard with Shift+F10 or the Menu key.
 */
export function useContextMenu<T>(build: (target: T) => { title?: string; items: MenuItem[] }) {
  const [open, setOpen] = useState<{ target: T; x: number; y: number; h: number; from: HTMLElement | null } | null>(null);
  const close = useCallback(() => {
    setOpen((o) => {
      o?.from?.focus?.({ preventScroll: true });
      return null;
    });
  }, []);
  const bind = (target: T) => ({
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      e.preventDefault();
      setOpen({ target, x: e.clientX, y: e.clientY, h: 0, from: e.currentTarget });
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setOpen({ target, x: r.left + 16, y: r.bottom + 4, h: r.height, from: e.currentTarget });
      }
    },
  });
  const built = open ? build(open.target) : null;
  const menu = open && built ? <MenuList items={built.items} title={built.title} x={open.x} y={open.y} anchorH={open.h} onClose={close} /> : null;
  return { bind, menu };
}

/** A button that opens a menu under itself: the visible home of every right-click shortcut. */
export function MenuButton({
  items,
  title,
  label,
  children,
  className,
  width,
}: {
  items: MenuItem[];
  title?: string;
  /** The button's name. Leave it out when the visible text already names it. */
  label?: string;
  children: ReactNode;
  className?: string;
  width?: number;
}) {
  const [at, setAt] = useState<{ x: number; y: number; h: number; center: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setAt(null);
    btn.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => {
          if (at) return setAt(null);
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: width && r.right - width > 8 ? r.right - width : r.left, y: r.bottom + 4, h: r.height, center: r.left + r.width / 2 });
        }}
        className={className}
      >
        {children}
      </button>
      {at ? <MenuList items={items} title={title} x={at.x} y={at.y} anchorH={at.h} originX={at.center} onClose={close} width={width} /> : null}
    </>
  );
}

/**
 * A button that opens a small card of detail above or below itself, like a usage readout: closes
 * on Escape, a click outside, or when the page moves. For choices, use MenuButton instead.
 */
export function PopoverButton({
  label,
  children,
  card,
  className,
  width = 320,
  hover = false,
}: {
  label: string;
  children: ReactNode;
  card: ReactNode;
  className?: string;
  width?: number;
  hover?: boolean;
}) {
  const [at, setAt] = useState<{ x: number; y: number; h: number; center: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel]);
  const [preview, setPreview] = useState(false);
  const leave = () => {
    cancel();
    if (preview) timer.current = setTimeout(() => setAt(null), 180);
  };
  const show = (button: HTMLButtonElement, passive: boolean) => {
    const r = button.getBoundingClientRect();
    setPreview(passive);
    setAt({ x: r.right - width, y: r.bottom + 4, h: r.height, center: r.left + r.width / 2 });
  };
  const close = useCallback(() => {
    setAt(null);
    btn.current?.focus({ preventScroll: true });
  }, []);
  const pos = useClamp(box, at?.x ?? 0, at?.y ?? 0, at?.h ?? 0, at?.center);
  useEffect(() => {
    if (!at) return;
    if (!preview) box.current?.focus({ preventScroll: true });
    // Select renders its menu in a portal. Treat it as part of the open popover.
    const childMenu = (t: EventTarget | null) => t instanceof Element && t.closest('[role="menu"]') &&
      box.current?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]');
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !btn.current?.contains(t) && !childMenu(t)) setAt(null);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && !childMenu(e.target) && close();
    const scrolled = (e: Event) => !box.current?.contains(e.target as Node) && !childMenu(e.target) && setAt(null);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [at, close, preview]);
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        onPointerEnter={hover ? (e) => {
          cancel();
          if (!at && e.pointerType === "mouse") {
            timer.current = setTimeout(() => {
              if (btn.current?.matches(":hover") && !document.querySelector('[role="menu"]')) show(btn.current, true);
            }, HOVER_DELAY);
          }
        } : undefined}
        onPointerLeave={hover ? leave : undefined}
        onClick={(e) => {
          cancel();
          if (at && !preview) return setAt(null);
          show(e.currentTarget, false);
        }}
        className={className}
      >
        {children}
      </button>
      {at
        ? createPortal(
            <div
              ref={box}
              onPointerEnter={cancel}
              onPointerLeave={hover ? leave : undefined}
              onClick={(e) => { if ((e.target as Element).closest("a")) setAt(null); }}
              role="dialog"
              aria-label={label}
              tabIndex={-1}
              className={cx(floatCard, "float-in orbit-popover fixed z-[60] max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain p-4 focus:outline-none")}
              style={{ left: pos.left, top: pos.top, width }}
            >
              {card}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

type Opt = { value: string; label: string; disabled: boolean };
function optionsOf(children: ReactNode): Opt[] {
  const out: Opt[] = [];
  Children.forEach(children, (c) => {
    if (!isValidElement(c)) return;
    const p = c.props as { value?: unknown; children?: ReactNode; disabled?: boolean };
    if (c.type === "option") {
      const label = Children.toArray(p.children).join("");
      out.push({ value: String(p.value ?? label), label, disabled: !!p.disabled });
    } else if (p.children) out.push(...optionsOf(p.children));
  });
  return out;
}

/**
 * A dropdown with the same props as a native select (value, onChange, id, disabled and <option>
 * children), drawn as Ubyss's own menu so it matches every other menu. A <label htmlFor> still
 * names it, and onChange gets an event whose target.value is the chosen value.
 */
export function Select({
  id,
  value,
  onChange,
  disabled,
  className,
  children,
  title,
  "aria-label": ariaLabel,
  "aria-labelledby": labelledBy,
  "aria-invalid": invalid,
}: SelectHTMLAttributes<HTMLSelectElement>) {
  const options = optionsOf(children);
  const current = options.find((o) => o.value === String(value ?? ""));
  const [at, setAt] = useState<{ x: number; y: number; h: number; w: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setAt(null);
    btn.current?.focus({ preventScroll: true });
  }, []);
  // The accessible name is the field's label followed by what is chosen, so it contains the visible text.
  const valueId = useId();
  const [labelId, setLabelId] = useState<string | null>(null);
  useEffect(() => {
    if (!id || ariaLabel || labelledBy) return;
    const label = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(id)}"]`);
    if (!label) return;
    if (!label.id) label.id = `${id}-label`;
    setLabelId(label.id);
  }, [id, ariaLabel, labelledBy]);
  const named = labelledBy ? `${labelledBy} ${valueId}` : labelId ? `${labelId} ${valueId}` : undefined;
  const pick = (v: string) => onChange?.({ target: { value: v }, currentTarget: { value: v } } as unknown as ChangeEvent<HTMLSelectElement>);
  const open = (r: DOMRect) => setAt({ x: r.left, y: r.bottom + 4, h: r.height, w: Math.max(r.width, 180) });
  return (
    <>
      <button
        ref={btn}
        id={id}
        type="button"
        title={title}
        disabled={disabled}
        aria-label={ariaLabel ? `${ariaLabel}: ${current?.label ?? "none chosen"}` : undefined}
        aria-labelledby={ariaLabel ? undefined : named}
        aria-invalid={invalid}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => (at ? setAt(null) : open(e.currentTarget.getBoundingClientRect()))}
        onKeyDown={(e) => {
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !at) {
            e.preventDefault();
            open(e.currentTarget.getBoundingClientRect());
          }
        }}
        className={cx(
          "press inline-flex h-9 min-w-0 items-center gap-2 rounded-lg border border-line-strong bg-raised px-3 text-left text-[13px] text-ink transition-[background-color,border-color,transform] hover:border-line-strong hover:bg-raised-2 disabled:cursor-not-allowed disabled:opacity-60",
          className,
        )}
      >
        <span id={valueId} className="min-w-0 flex-1 truncate">
          {current?.label ?? <span className="text-muted">Choose…</span>}
        </span>
        <Icons.DownIcon size={14} className="shrink-0 text-muted" />
      </button>
      {at ? (
        <MenuList
          items={options.map((o) => ({ label: o.label, checked: o.value === String(value ?? ""), disabled: o.disabled, onSelect: () => pick(o.value) }))}
          x={at.x}
          y={at.y}
          anchorH={at.h}
          width={at.w}
          onClose={close}
          searchable={options.length > 12}
        />
      ) : null}
    </>
  );
}

/** Three dots: opens the row's full set of actions. */
export function MoreButton({ items, title, label }: { items: MenuItem[]; title?: string; label: string }) {
  return (
    <MenuButton
      items={items}
      title={title}
      label={label}
      width={240}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink"
    >
      <Icons.MoreIcon size={16} />
    </MenuButton>
  );
}

/** A choice shown as a button with its current value; opens a menu of options with explanations. */
export function ChoiceMenu<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
  disabled,
}: {
  value: T;
  options: { value: T; label: string; description?: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const current = options.find((o) => o.value === value);
  if (disabled) {
    return <span className={cx("inline-flex h-9 items-center px-3 text-[13px] text-ink-2", className)}>{current?.label ?? value}</span>;
  }
  return (
    <MenuButton
      label={`${label}: ${current?.label ?? value}`}
      width={300}
      items={options.map((o) => ({ label: o.label, description: o.description, checked: o.value === value, onSelect: () => onChange(o.value) }))}
      className={cx(
        "press flex h-9 items-center gap-2 rounded-lg border border-line bg-raised px-3 text-left text-[13px] text-ink transition-[background-color,border-color,transform] hover:border-line-strong hover:bg-raised-2",
        className,
      )}
    >
      <span className="min-w-0 flex-1 truncate">{current?.label ?? value}</span>
      <Icons.DownIcon size={14} className="shrink-0 text-muted" />
    </MenuButton>
  );
}

// -------------------------------------------------------------- Hover cards

/**
 * Detail on hover or keyboard focus, after a short pause. Never the only copy of a number or an
 * action: the card adds context (progress, budgets, full dates) to something already on screen.
 */
/** How long the pointer rests on something before its hover card opens. */
const HOVER_DELAY = 1000;

export function HoverCard({
  card,
  children,
  side = "bottom",
  align = "start",
  width = 280,
  className,
  focusable,
}: {
  card: ReactNode;
  children: ReactNode;
  side?: "bottom" | "right";
  align?: "start" | "end";
  width?: number;
  className?: string;
  /** Make the wrapper itself reachable with Tab, for triggers that are plain text. */
  focusable?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set by a click or right-click on the trigger; cleared when the pointer leaves. */
  const quiet = useRef(false);
  const [at, setAt] = useState<DOMRect | null>(null);
  const show = (delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    if (quiet.current) return;
    timer.current = setTimeout(() => {
      // Not over a menu or window that opened in the meantime.
      if (quiet.current || document.querySelector('[role="menu"]')) return;
      const r = ref.current?.getBoundingClientRect();
      if (!r) return;
      setAt(r);
    }, delay);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setAt(null);
  };
  /** A click or right-click means the person is acting, not reading: close and stay closed until they move away. */
  const hush = () => {
    quiet.current = true;
    hide();
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    window.addEventListener("scroll", off, true);
    window.addEventListener("contextmenu", off, true);
    window.addEventListener("pointerdown", off, true);
    return () => {
      window.removeEventListener("scroll", off, true);
      window.removeEventListener("contextmenu", off, true);
      window.removeEventListener("pointerdown", off, true);
    };
  }, [at]);

  return (
    <span
      ref={ref}
      className={cx("relative", className)}
      tabIndex={focusable ? 0 : undefined}
      aria-describedby={at ? id : undefined}
      onPointerEnter={(e) => e.pointerType === "mouse" && show(HOVER_DELAY)}
      onPointerLeave={() => {
        quiet.current = false;
        hide();
      }}
      onPointerDownCapture={hush}
      onContextMenuCapture={hush}
      // Keyboard focus opens it at once; focus from a mouse click does not.
      onFocus={(e) => e.target.matches(":focus-visible") && show(0)}
      onBlur={hide}
      onKeyDown={(e) => e.key === "Escape" && hide()}
    >
      {children}
      {at ? <FloatingCard id={id} anchor={at} alongside={side === "right"} x={align === "end" ? at.right - width : at.left} width={width}>{card}</FloatingCard> : null}
    </span>
  );
}

function FloatingCard({ id, x, anchor, alongside, width, children }: { id: string; x: number; anchor: DOMRect; alongside?: boolean; width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useClamp(ref, x, anchor.bottom, 0, x, anchor, alongside);
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className={cx(floatCard, "float-in orbit-popover max-w-[calc(100vw-1rem)] pointer-events-none fixed z-[55] p-4 text-[13px] text-ink-2")}
      style={{ left: pos.left, top: pos.top, width }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** A thin bar against a limit, with the figures in mono. Used in hover cards and headers. */
export function Meter({ used, of, tone }: { used: number; of: number; tone?: "accent" | "warn" | "bad" }) {
  const pct = of > 0 ? Math.min(100, (used / of) * 100) : 0;
  const t = tone ?? (pct >= 100 ? "bad" : pct >= 80 ? "warn" : "accent");
  return (
    <span className="block h-1 overflow-hidden rounded-sm bg-line" role="img" aria-label={`${Math.round(pct)}% used`}>
      <span className={cx("block h-full min-w-0.5 rounded-sm", t === "bad" ? "bg-bad" : t === "warn" ? "bg-warn-strong" : "bg-chart")} style={{ width: `${pct}%` }} />
    </span>
  );
}

// --------------------------------------------------------- Drawer and modal

let locks = 0;
let startY = 0;
let startX = 0;

/** Whether an element can still scroll the way a finger is moving it. */
function canScroll(el: HTMLElement, dx: number, dy: number): boolean {
  const st = getComputedStyle(el);
  if (Math.abs(dy) >= Math.abs(dx)) {
    if (!/(auto|scroll)/.test(st.overflowY) || el.scrollHeight <= el.clientHeight) return false;
    // Finger down pulls content up, toward the top.
    return dy > 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  }
  if (!/(auto|scroll)/.test(st.overflowX) || el.scrollWidth <= el.clientWidth) return false;
  return dx > 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
}

const touchStart = (e: TouchEvent) => {
  startY = e.touches[0]?.clientY ?? 0;
  startX = e.touches[0]?.clientX ?? 0;
};
/**
 * Phones scroll the page under an open window even when the page has overflow hidden, so a
 * touch only moves something that can scroll inside the window on top, and only while it has
 * room left; at the end of a list the page behind stays put instead of taking over.
 */
const touchMove = (e: TouchEvent) => {
  if (e.touches.length > 1) return; // pinch zoom stays free
  const layers = document.querySelectorAll<HTMLElement>('[aria-modal="true"], [data-scroll-lock-allow], [role="menu"], [role="listbox"]');
  const top = layers[layers.length - 1];
  const target = e.target as HTMLElement | null;
  if (!top || !target || !top.contains(target)) {
    if (e.cancelable) e.preventDefault();
    return;
  }
  const dy = (e.touches[0]?.clientY ?? 0) - startY;
  const dx = (e.touches[0]?.clientX ?? 0) - startX;
  for (let el: HTMLElement | null = target; el && el !== top.parentElement; el = el.parentElement) {
    if (canScroll(el, dx, dy)) return;
  }
  if (e.cancelable) e.preventDefault();
};

/**
 * While a drawer, window, palette or the phone menu is open, only it scrolls: the page behind
 * keeps its place, by wheel, keys or touch, and loses its scrollbar; the gap the scrollbar
 * leaves is padded so nothing shifts sideways. Used by every overlay; never lock per component.
 */
export function useScrollLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    if (locks++ === 0) {
      const gap = window.innerWidth - root.clientWidth;
      root.style.overflow = "hidden";
      root.style.overscrollBehavior = "none";
      if (gap > 0) root.style.paddingRight = `${gap}px`;
      // Pages that scroll inside a column (the Tasks split) hold still too.
      for (const el of document.querySelectorAll<HTMLElement>("[data-page-scroll]")) el.style.overflowY = "hidden";
      document.addEventListener("touchstart", touchStart, { capture: true, passive: true });
      document.addEventListener("touchmove", touchMove, { capture: true, passive: false });
    }
    return () => {
      if (--locks === 0) {
        root.style.overflow = "";
        root.style.overscrollBehavior = "";
        root.style.paddingRight = "";
        for (const el of document.querySelectorAll<HTMLElement>("[data-page-scroll]")) el.style.overflowY = "";
        document.removeEventListener("touchstart", touchStart, true);
        document.removeEventListener("touchmove", touchMove, true);
      }
    };
  }, [on]);
}

/** Open drawers and dialogs, the newest last: only the one on top answers Escape and keeps Tab inside it. */
const openDialogs: object[] = [];
/** A drawer or dialog is open: page-level keys such as Escape belong to it. */
export const dialogOpen = () => openDialogs.length > 0;

export function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  // The latest onClose, read when a key arrives: the listener stays put across renders, so a render in the
  // middle of a key press (one overlay closing under another) cannot drop it.
  const close = useRef(onClose);
  close.current = onClose;
  useScrollLock(open);
  useEffect(() => {
    if (!open) return;
    const me = {};
    openDialogs.push(me);
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== me) return;
      if (e.key === "Escape" && !document.querySelector('[role="menu"]')) {
        e.stopPropagation();
        close.current();
      }
      if (e.key === "Tab" && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input,textarea,select,[tabindex="0"]')];
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      openDialogs.splice(openDialogs.indexOf(me), 1);
      before?.focus?.({ preventScroll: true });
    };
  }, [open]);
  return ref;
}

/** Detail over the list, from the right. The list keeps its place; Escape or the backdrop closes it. */
export function Drawer({ open, onClose, label, children, width = 520 }: { open: boolean; onClose: () => void; label: string; children: ReactNode; width?: number }) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-x-0 bottom-0 top-[var(--bar-h)] z-50">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="drawer-in absolute inset-y-0 right-0 flex max-w-full flex-col overscroll-contain border-l border-line bg-surface focus:outline-none"
        style={{ width }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** `top`: above menus and popovers too, for a question asked from inside one (a confirm). */
/**
 * A window. Give `height` to any window whose content changes while it is open (a search, filters, tabs, a list
 * that loads): it then keeps one size, and the part inside that changes scrolls instead of the window resizing and
 * jumping. Windows that only hold a fixed form fit their content.
 */
export function Modal({ open, onClose, label, children, width = 480, height, top }: { open: boolean; onClose: () => void; label: string; children: ReactNode; width?: number; height?: number; top?: boolean }) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className={cx("fixed inset-x-0 bottom-0 top-[var(--bar-h)] flex items-center justify-center overflow-hidden p-4 pb-[calc(1rem+var(--bar-h))]", top ? "z-[70]" : "z-50")}>
      <div className="fixed inset-x-0 bottom-0 top-[var(--bar-h)] bg-black/60" onClick={onClose} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="float-in relative flex max-h-full max-w-full flex-col overflow-y-auto overscroll-contain rounded-2xl border border-line-strong bg-surface shadow-[var(--shadow-float)] focus:outline-none"
        style={{ width, ...(height ? { height: `min(${height}px, 100%)` } : {}) }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function CloseButton({ onClick, label = "Close" }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink"
    >
      <Icons.CloseIcon size={16} />
    </button>
  );
}

// -------------------------------------------------------------- Info notes

/**
 * An "i" in a circle that holds the explanation a screen would otherwise type out. It opens when the
 * pointer rests on it for a moment, at once on keyboard focus, and on click or tap; Escape, leaving or a
 * scroll closes it. Use it only where the explanation is needed; most labels need none.
 */
export function Info({ children, label = "More about this", width = 280, className }: { children: ReactNode; label?: string; width?: number; className?: string }) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [at, setAt] = useState<DOMRect | null>(null);
  const place = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setAt(r);
  };
  const open = (delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(place, delay);
  };
  const close = () => {
    if (timer.current) clearTimeout(timer.current);
    setAt(null);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (!at) return;
    const off = (e: Event) => {
      if (e.type === "pointerdown" && ref.current?.contains(e.target as Node)) return;
      setAt(null);
    };
    window.addEventListener("scroll", off, true);
    window.addEventListener("pointerdown", off, true);
    return () => {
      window.removeEventListener("scroll", off, true);
      window.removeEventListener("pointerdown", off, true);
    };
  }, [at]);
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-describedby={at ? id : undefined}
      aria-expanded={!!at}
      className={cx(
        "-m-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full align-[-6px] text-muted transition-colors duration-150 hover:text-ink-2 focus-visible:text-ink-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-ink",
        className,
      )}
      onPointerEnter={(e) => e.pointerType === "mouse" && open(250)}
      onPointerLeave={(e) => e.pointerType === "mouse" && close()}
      onFocus={(e) => e.target.matches(":focus-visible") && open(0)}
      onBlur={close}
      onKeyDown={(e) => e.key === "Escape" && close()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (at) close();
        else open(0);
      }}
    >
      <Icons.QuestionIcon size={16} />
      {at ? (
        <FloatingCard id={id} anchor={at} x={at.left - 12} width={width}>
          <span className="block whitespace-normal text-left font-normal leading-relaxed">{children}</span>
        </FloatingCard>
      ) : null}
    </button>
  );
}
