import type { ComponentChildren, JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ALL } from "../../shared/availability";
import { DECLINE, optionFor, searchOptions, type Options, type Same } from "../choices";

let uid = 0;
const useId = () => useState(() => `c${++uid}`)[0];

export function Field(props: {
  label: string;
  help?: ComponentChildren;
  extra?: ComponentChildren;
  wide?: boolean | "full";
  children: (id: string) => ComponentChildren;
}) {
  const id = useId();
  return (
    <div class={props.wide === "full" ? "field full" : props.wide ? "field wide" : "field"}>
      <label for={id}>{props.label}</label>
      {props.children(id)}
      {props.extra}
      {props.help && <p class="help">{props.help}</p>}
    </div>
  );
}

const FORMATS = {
  decimal: (s: string) => s.replace(/[^\d.]/g, "").replace(/^(\d*\.\d*).*$/, "$1"),
  digits: (s: string) => s.replace(/\D/g, ""),
  phone: (s: string) => s.replace(/[^\d\s()+.-]/g, ""),
};
export type Format = keyof typeof FORMATS;

/** A text box that takes only the characters its format has, with the matching on-screen keyboard. */
const formatted = (format: Format, onInput: (v: string) => void): JSX.InputHTMLAttributes<HTMLInputElement> => ({
  inputMode: format === "decimal" ? "decimal" : format === "digits" ? "numeric" : "tel",
  onInput: (e) => {
    const box = e.currentTarget;
    const v = FORMATS[format](box.value);
    // Set here too: an unchanged value draws nothing new, which would leave the refused character showing.
    if (box.value !== v) box.value = v;
    onInput(v);
  },
});

export function TextInput(props: {
  label: string;
  help?: ComponentChildren;
  value: string;
  onInput: (v: string) => void;
  type?: string;
  multiline?: boolean;
  placeholder?: string;
  extra?: ComponentChildren;
  wide?: boolean | "full";
  format?: Format;
}) {
  return (
    <Field label={props.label} help={props.help} extra={props.extra} wide={props.wide}>
      {(id) =>
        props.multiline ? (
          <textarea
            id={id}
            rows={5}
            value={props.value}
            placeholder={props.placeholder}
            onInput={(e) => props.onInput(e.currentTarget.value)}
          />
        ) : (
          <input
            id={id}
            type={props.type ?? "text"}
            value={props.value}
            placeholder={props.placeholder}
            {...(props.format
              ? formatted(props.format, props.onInput)
              : { onInput: (e) => props.onInput(e.currentTarget.value) })}
          />
        )
      }
    </Field>
  );
}

/** Yes / No / Unset segmented control, plus Decline where allowed; or the few `options` given. */
export function TriState(props: {
  label: string;
  help?: ComponentChildren;
  value: string;
  decline?: boolean;
  options?: [string, string][];
  onChange: (v: string) => void;
}) {
  const opts: [string, string][] = props.options ?? [
    ["yes", "Yes"],
    ["no", "No"],
    ...(props.decline ? ([["decline", "Decline"]] as [string, string][]) : []),
    ["", "Unset"],
  ];
  const id = useId();
  return (
    <div class="field">
      <span class="label" id={id}>
        {props.label}
      </span>
      <div class="seg" role="radiogroup" aria-labelledby={id}>
        {opts.map(([v, t]) => (
          <button
            type="button"
            role="radio"
            aria-checked={props.value === v}
            class={props.value === v ? "on" : ""}
            onClick={() => props.onChange(v)}
          >
            {t}
          </button>
        ))}
      </div>
      {props.help && <p class="help">{props.help}</p>}
    </div>
  );
}

/** Any combination of a few short choices, as a compact grid of on/off buttons, with All (stored as "All") beside the label. */
export function Picks(props: {
  label: string;
  help?: ComponentChildren;
  value: string[];
  options: [string, string][];
  columns: number;
  onChange: (v: string[]) => void;
}) {
  const id = useId();
  const all = props.value.includes(ALL);
  const known = props.options.map(([v]) => v);
  // Kept from before the picker and not one of its choices: shown so it can be removed.
  const others = props.value.filter((v) => v !== ALL && !known.includes(v));
  const on = (v: string) => all || props.value.includes(v);
  const toggle = (v: string) => {
    const next = [...known, ...others].filter((k) => (k === v ? !on(k) : on(k)));
    props.onChange(known.every((k) => next.includes(k)) ? [ALL] : next);
  };
  const button = (v: string, text: string, pressed: boolean, onClick: () => void) => (
    <button type="button" aria-label={v} aria-pressed={pressed} class={pressed ? "on" : ""} onClick={onClick}>
      {text}
    </button>
  );
  return (
    <div class="field picks" role="group" aria-labelledby={id}>
      <div class="picks-head">
        <span class="label" id={id}>
          {props.label}
        </span>
        {button(ALL, ALL, all, () => props.onChange(all ? [] : [ALL]))}
      </div>
      <div class="picks-grid" style={{ gridTemplateColumns: `repeat(${props.columns}, 1fr)` }}>
        {props.options.map(([v, text]) => button(v, text, on(v), () => toggle(v)))}
      </div>
      {others.length > 0 && (
        <div class="picks-others">
          {others.map((v) => button(v, `${v} ×`, true, () => props.onChange(props.value.filter((x) => x !== v))))}
        </div>
      )}
      {props.help && <p class="help">{props.help}</p>}
    </div>
  );
}

/** The options in order of preference: each click gives one the next place, or takes its place away. */
export function Rank(props: {
  label: string;
  help?: ComponentChildren;
  value: string[];
  options: [string, string][];
  columns: number;
  /** Shown in place of the order: with no options, and with none ranked. */
  empty: string;
  unranked: string;
  onChange: (v: string[]) => void;
}) {
  const id = useId();
  const { options, value } = props;
  const text = new Map(options);
  // Ranked once but not an option now: keeps its place for when it is again.
  const order = value.filter((v) => text.has(v));
  return (
    <div class="field picks" role="group" aria-labelledby={id}>
      <div class="picks-head">
        <span class="label" id={id}>
          {props.label}
        </span>
        {order.length > 0 && (
          <button type="button" onClick={() => props.onChange([])}>
            Clear
          </button>
        )}
      </div>
      <div class="picks-grid" style={{ gridTemplateColumns: `repeat(${props.columns}, 1fr)` }}>
        {options.map(([v, t]) => {
          const place = order.indexOf(v) + 1;
          return (
            <button
              type="button"
              aria-label={place ? `${v}, ranked ${place}` : v}
              aria-pressed={place > 0}
              class={place ? "on" : ""}
              onClick={() => props.onChange(place ? value.filter((x) => x !== v) : [...value, v])}
            >
              {t}
              {place > 0 && <sup>{place}</sup>}
            </button>
          );
        })}
      </div>
      <p class="help" role="status">
        {!options.length
          ? props.empty
          : order.length
            ? `Order: ${order.map((v) => text.get(v)).join(", ")}`
            : props.unranked}
      </p>
      {props.help && options.length > 0 && <p class="help">{props.help}</p>}
    </div>
  );
}

export function TagInput(props: {
  label: string;
  help?: ComponentChildren;
  value: string[];
  onChange: (v: string[]) => void;
  extra?: ComponentChildren;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const parts = draft
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !props.value.includes(s));
    if (parts.length) props.onChange([...props.value, ...parts]);
    setDraft("");
  };
  return (
    <Field label={props.label} help={props.help} extra={props.extra}>
      {(id) => (
        <div class="tags">
          {props.value.map((t) => (
            <span class="tag">
              {t}
              <button
                type="button"
                aria-label={`Remove ${t}`}
                onClick={() => props.onChange(props.value.filter((x) => x !== t))}
              >
                ×
              </button>
            </span>
          ))}
          <input
            id={id}
            value={draft}
            placeholder="Type and press Enter"
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                add();
              } else if (e.key === "Backspace" && !draft && props.value.length)
                props.onChange(props.value.slice(0, -1));
            }}
            onBlur={add}
          />
        </div>
      )}
    </Field>
  );
}

/** An on/off switch. Its text names it but isn't a <label>, so only a click on the switch itself changes it. */
export function Toggle(props: {
  label: string;
  help?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div class="field toggle">
      <input
        type="checkbox"
        aria-labelledby={id}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.currentTarget.checked)}
      />
      <span class="label" id={id}>
        {props.label}
      </span>
      {props.help && <p class="help">{props.help}</p>}
    </div>
  );
}

export function NumberInput(props: {
  label: string;
  help?: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <Field label={props.label} help={props.help}>
      {(id) => (
        <input
          id={id}
          type="number"
          min={props.min}
          max={props.max}
          value={props.value}
          onChange={(e) => {
            const n = Math.round(Number(e.currentTarget.value));
            if (Number.isFinite(n)) props.onChange(Math.min(props.max, Math.max(props.min, n)));
          }}
        />
      )}
    </Field>
  );
}

const OTHER = "\0other";

/** `other`: the text of a last option that opens a box for an answer the list lacks. */
export function SelectInput(props: {
  label: string;
  help?: ComponentChildren;
  value: string;
  options: Options;
  same?: Same;
  other?: string;
  format?: Format | "date";
  onChange: (v: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const found = optionFor(props.value, props.options, props.same);
  const other = !!props.other && (typing || !found);
  return (
    <Field label={props.label} help={props.help}>
      {(id) => (
        <>
          <select
            id={id}
            value={other ? OTHER : (found?.[0] ?? props.value)}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setTyping(v === OTHER);
              props.onChange(v === OTHER ? "" : v);
            }}
          >
            {props.options.map(([v, t]) => (
              <option value={v}>{t}</option>
            ))}
            {props.other && <option value={OTHER}>{props.other}</option>}
            {/* An answer from before the list: kept until another is picked. */}
            {!found && !props.other && <option value={props.value}>{props.value}</option>}
          </select>
          {other && (
            <input
              class="other"
              aria-label={`${props.label}: your answer`}
              placeholder="Type your answer"
              value={props.value}
              onBlur={() => setTyping(false)}
              {...(props.format && props.format !== "date"
                ? formatted(props.format, props.onChange)
                : { type: props.format, onInput: (e) => props.onChange(e.currentTarget.value) })}
            />
          )}
        </>
      )}
    </Field>
  );
}

/** A long list searched by typing; only a listed answer is taken, or with `other`, one confirmed as typed. */
export function Combobox(props: {
  label: string;
  help?: ComponentChildren;
  value: string;
  options: Options;
  same?: Same;
  other?: boolean;
  placeholder?: string;
  /** What typing lists, in place of the options whose text matches. */
  find?: (query: string) => Options;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  /** Null until something is typed: the box shows the answer and the list shows everything. */
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const found = optionFor(props.value, props.options, props.same);
  const hits = props.find?.(query ?? "") ?? searchOptions(query ?? "", props.options, props.same);
  const typed = query?.trim();
  if (props.other && typed && !optionFor(typed, props.options, props.same)) hits.push([typed, `Use “${typed}”`]);

  const show = () => {
    if (open) return;
    setOpen(true);
    setActive(found ? props.options.indexOf(found) : -1);
  };
  const close = () => {
    setOpen(false);
    setQuery(null);
  };
  const pick = (v: string) => {
    if (v !== props.value) props.onChange(v);
    close();
  };
  const move = (d: number) => {
    if (!open) show();
    else if (hits.length) setActive((active + d + hits.length + (active < 0 && d < 0 ? 1 : 0)) % hits.length);
  };
  return (
    <Field
      label={props.label}
      help={props.help}
      extra={
        props.value &&
        !found &&
        !props.other && (
          <p class="help help-warn" role="status">
            ⚠ “{props.value}” isn't in the list. Pick the matching one.
          </p>
        )
      }
    >
      {(id) => (
        <div class="combo">
          <input
            id={id}
            role="combobox"
            autocomplete="off"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-activedescendant={open && hits[active] ? `${id}-${active}` : undefined}
            placeholder={props.placeholder ?? "Type to search"}
            value={query ?? found?.[1] ?? props.value}
            onFocus={(e) => e.currentTarget.select()}
            onClick={show}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setOpen(true);
              setActive(e.currentTarget.value.trim() ? 0 : -1);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                move(e.key === "ArrowDown" ? 1 : -1);
              } else if (e.key === "Enter" && open) {
                e.preventDefault();
                if (hits[active]) pick(hits[active][0]);
              } else if (e.key === "Escape") close();
            }}
            onBlur={() => {
              // Emptied, or a listed answer typed in full; a half-typed one goes back to what it was.
              const full = typed ? optionFor(typed, props.options, props.same)?.[0] : query === null ? undefined : "";
              if (full === undefined) close();
              else pick(full);
            }}
          />
          {open && (
            <ul role="listbox" id={`${id}-list`} aria-label={props.label}>
              {hits.map(([v, t], i) => (
                <ComboOption id={`${id}-${i}`} active={i === active} chosen={v === found?.[0]} onPick={() => pick(v)}>
                  {t}
                </ComboOption>
              ))}
              {!hits.length && <li class="none">No match</li>}
            </ul>
          )}
        </div>
      )}
    </Field>
  );
}

function ComboOption(props: {
  id: string;
  active: boolean;
  chosen: boolean;
  onPick: () => void;
  children: ComponentChildren;
}) {
  useEffect(() => {
    if (props.active) document.getElementById(props.id)?.scrollIntoView({ block: "nearest" });
  }, [props.active]);
  return (
    <li
      id={props.id}
      role="option"
      aria-selected={props.chosen}
      class={props.active ? "on" : ""}
      // Keeps the focus in the box, whose blur would close the list before the click.
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onPick}
    >
      {props.children}
    </li>
  );
}

/** Any number of listed choices. `other` adds a box for ones the list lacks; `decline`, a choice that replaces the rest. */
export function Checks(props: {
  label: string;
  help?: ComponentChildren;
  value: string[];
  options: Options;
  other?: boolean;
  decline?: boolean;
  onChange: (v: string[]) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [declined] = DECLINE[0];
  const listed = (v: string) => optionFor(v, props.options)?.[0];
  const given = props.value.filter((v) => v !== declined);
  const others = given.filter((v) => !listed(v));
  const box = (text: string, checked: boolean, onChange: (on: boolean) => void) => (
    <label class="inline">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} /> {text}
    </label>
  );
  // Not a fieldset: its tip would be placed from under the legend, so over it.
  return (
    <div class="field" role="group" aria-labelledby={id}>
      <span class="label" id={id}>
        {props.label}
      </span>
      {/* In a box of their own: a label directly in a field is its name, and marked as such. */}
      <div class="checks">
        {props.options.map(([v, text]) =>
          box(
            text,
            given.some((x) => listed(x) === v),
            (on) => props.onChange(on ? [...given, v] : given.filter((x) => listed(x) !== v)),
          ),
        )}
        {props.other &&
          box("Other…", open || others.length > 0, (on) => {
            setOpen(on);
            if (!on && others.length) props.onChange(given.filter(listed));
          })}
        {props.decline &&
          box(DECLINE[0][1], props.value.includes(declined), (on) => {
            setOpen(false);
            props.onChange(on ? [declined] : []);
          })}
      </div>
      {props.other && (open || others.length > 0) && (
        <TagInput
          label={`Other ${props.label.toLowerCase()}`}
          value={others}
          onChange={(v) => props.onChange([...given.filter(listed), ...v])}
        />
      )}
      {props.help && <p class="help">{props.help}</p>}
    </div>
  );
}

/** One answer for each of some names: a row per name, in a box that scrolls when there are many. */
export function PerName(props: {
  label: string;
  help?: ComponentChildren;
  names: string[];
  value: Record<string, string>;
  options: Options;
  onChange: (v: Record<string, string>) => void;
}) {
  const id = useId();
  return (
    <div class="field" role="group" aria-labelledby={id}>
      <span class="label" id={id}>
        {props.label}
      </span>
      <div class="per-name">
        {props.names.map((name) => (
          <label key={name}>
            <span>{name}</span>
            <select
              value={props.value[name] ?? ""}
              onChange={(e) => {
                const { [name]: _, ...rest } = props.value;
                const v = e.currentTarget.value;
                props.onChange(v ? { ...rest, [name]: v } : rest);
              }}
            >
              {props.options.map(([v, t]) => (
                <option value={v}>{t}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {props.help && <p class="help">{props.help}</p>}
    </div>
  );
}

/** Repeatable cards with add / remove / reorder. */
export function Cards<T>(props: {
  title: string;
  items: T[];
  make: () => T;
  /** Under the Add button. */
  help?: ComponentChildren;
  onChange: (items: T[]) => void;
  render: (item: T, update: (fn: (t: T) => void) => void, index: number) => ComponentChildren;
}) {
  const { items, onChange } = props;
  const move = (i: number, d: number) => {
    const next = [...items];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <section class="cards">
      {items.map((it, i) => (
        <div class="card">
          <div class="card-head">
            <b>
              {props.title} {i + 1}
            </b>
            <span>
              <button
                type="button"
                class="btn small"
                disabled={i === 0}
                onClick={() => move(i, -1)}
                aria-label="Move up"
              >
                ↑
              </button>
              <button
                type="button"
                class="btn small"
                disabled={i === items.length - 1}
                onClick={() => move(i, 1)}
                aria-label="Move down"
              >
                ↓
              </button>
              <button type="button" class="btn small danger" onClick={() => onChange(items.filter((_, j) => j !== i))}>
                Remove
              </button>
            </span>
          </div>
          {props.render(
            it,
            (fn) => {
              const next = structuredClone(items);
              fn(next[i]);
              onChange(next);
            },
            i,
          )}
        </div>
      ))}
      <button type="button" class="btn" onClick={() => onChange([...items, props.make()])}>
        + Add {props.title.toLowerCase()}
      </button>
      {props.help && <p class="help">{props.help}</p>}
    </section>
  );
}
