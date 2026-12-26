import { useEffect, useId, useRef } from "preact/hooks";
import { unsetFields, type UnsetFields } from "../../background/services/unsetFields";
import { availabilityWarnings } from "../../shared/availability";
import { ONE_PAGE_WORDS } from "../../shared/constants";
import type { Profile as ProfileData, Settings } from "../../shared/types";
import {
  Cards,
  Checks,
  Combobox,
  Meter,
  NumberInput,
  Picks,
  Rank,
  SelectInput,
  TagInput,
  TextInput,
  Toggle,
  TriState,
} from "../components/controls";
import { regionsOf, sameCountry } from "../choices";
import { PROFILE_GROUPS, type CardSpec, type FieldSpec } from "../profileFields";
import { completeness, getPath, save, setPath, useProfile, useStored } from "../store";

/** In a field's help, this also puts a dot on its label (styles.css): blank, and YOLO won't answer for it. */
function BlankTip() {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  // Read out with the field, whichever control it is.
  useEffect(() => {
    const field = tip.current!.closest(".field, .cards");
    const control = field?.querySelector("input, select, textarea, [role=radiogroup], button");
    control?.setAttribute("aria-describedby", id);
    return () => control?.removeAttribute("aria-describedby");
  }, []);
  return (
    <span class="blank-tip" role="tooltip" id={id} ref={tip}>
      Blank. If an application requires this, YOLO marks it Blocked instead of guessing.
    </span>
  );
}

/** Renders one field spec against `obj`; `change` receives the dotted path and the new value. */
function renderField(
  f: FieldSpec,
  obj: object,
  change: (path: string, v: unknown) => void,
  blank: boolean,
  warnings: string[] = [],
) {
  const v = getPath(obj, f.path);
  const set = (x: unknown) => change(f.path, x);
  const help = (f.help || blank || warnings.length > 0) && (
    <>
      {f.help}
      {blank && <BlankTip />}
      {warnings.map((w) => (
        <span class="help-warn" role="status">
          ⚠ {w}
        </span>
      ))}
    </>
  );
  switch (f.k) {
    case "yn":
    case "ynd":
      return (
        <TriState label={f.label} help={help} value={(v as string) ?? ""} decline={f.k === "ynd"} onChange={set} />
      );
    case "tags":
      return <TagInput label={f.label} help={help} value={(v as string[]) ?? []} onChange={set} />;
    case "bool":
      return <Toggle label={f.label} help={f.help} checked={!!v} onChange={set} />;
    case "select":
      return (
        <SelectInput
          label={f.label}
          help={help}
          value={(v as string) ?? ""}
          options={f.options}
          same={f.same}
          other={f.other}
          format={f.format}
          onChange={set}
        />
      );
    case "search": {
      const options = typeof f.options === "function" ? f.options(obj as ProfileData) : f.options;
      // No list for this profile (another country's regions): typed in, as below.
      if (!options.length) break;
      return (
        <Combobox
          label={f.label}
          help={help}
          value={(v as string) ?? ""}
          options={options}
          same={f.same}
          other={f.other}
          onChange={set}
        />
      );
    }
    case "picks":
      return (
        <Picks
          label={f.label}
          help={help}
          value={(v as string[]) ?? []}
          options={f.options}
          columns={f.columns}
          onChange={set}
        />
      );
    case "choice":
      return <TriState label={f.label} help={help} value={(v as string) ?? ""} options={f.options} onChange={set} />;
    case "rank":
      return (
        <Rank
          label={f.label}
          help={help}
          value={(v as string[]) ?? []}
          options={f.options(obj as ProfileData)}
          columns={f.columns}
          empty={f.empty}
          unranked={f.unranked}
          onChange={set}
        />
      );
    case "multi":
      return (
        <Checks
          label={f.label}
          help={help}
          value={(v as string[]) ?? []}
          options={f.options}
          other={f.other}
          decline={f.decline}
          onChange={set}
        />
      );
  }
  const format = f.k === "decimal" || f.k === "digits" || f.k === "phone" ? f.k : undefined;
  return (
    <TextInput
      label={f.label}
      help={help}
      value={(v as string) ?? ""}
      type={f.k === "textarea" || f.k === "search" || format ? undefined : f.k}
      multiline={f.k === "textarea"}
      format={format}
      onInput={set}
      extra={f.extra && renderField(f.extra, obj, change, false)}
      wide={f.wide}
    />
  );
}

export function Profile({ group }: { group: string }) {
  const [profile, update] = useProfile();
  const spec = PROFILE_GROUPS.find((g) => g.id === group) ?? PROFILE_GROUPS[0];
  if (!profile) return <p>Loading…</p>;
  const change = (path: string, v: unknown) =>
    update((p) => {
      const a = p.personal.address;
      // Another country's region doesn't carry over. The codes are read back from the names (profileSchema.ts).
      if (path === "personal.address.country") {
        if (a.country && sameCountry(a.country) !== sameCountry(v as string)) a.region = a.regionCode = "";
        a.countryCode = "";
      }
      if (path === "personal.address.region" && regionsOf(a.country).length) a.regionCode = "";
      setPath(p, path, v);
    });
  const warnings = availabilityWarnings(profile);
  const unset = unsetFields(profile);
  const blanksIn = (id: string) => [...unset.values()].filter((u) => u.group === id).length;
  return (
    <section>
      <h1>{spec.title}</h1>
      <Meter label="Profile completeness" value={completeness(profile)} />
      <p class="intro">{spec.intro}</p>
      <p class="intro">
        Filled-in fields are sent to the AI you chose (Gemini with your key, or Claude with your plan) when a form needs
        AI.
      </p>
      <nav class="subnav" aria-label="Profile sections">
        {PROFILE_GROUPS.map((g) => (
          <a href={`#/profile/${g.id}`} aria-current={g.id === spec.id ? "page" : undefined}>
            {g.title}
            {blanksIn(g.id) > 0 && (
              <span class="blank-dot">
                {blanksIn(g.id)}
                <span class="sr-only"> blank</span>
              </span>
            )}
          </a>
        ))}
      </nav>
      {blanksIn(spec.id) > 0 && <p class="help blank-dot">Can block YOLO if left blank</p>}
      <div class="form">
        {spec.items.map((item) =>
          "card" in item ? (
            <CardList card={item} profile={profile} unset={unset} change={change} />
          ) : (
            (!item.when || item.when(profile)) &&
            renderField(item, profile, change, unset.has(item.path), warnings[item.path])
          ),
        )}
        {spec.id === "essayGuidance" && <EssaySettings />}
      </div>
    </section>
  );
}

function EssaySettings() {
  const s = useStored("settings");
  if (!s) return <p>Loading…</p>;
  const set = (patch: Partial<Settings>) => void save({ settings: { ...s, ...patch } });
  return (
    <>
      <NumberInput
        label="Essay length (words)"
        help="Target length when a question gives no limit."
        value={s.essayDefaultWords}
        min={10}
        max={2000}
        onChange={(essayDefaultWords) => set({ essayDefaultWords })}
      />
      <NumberInput
        label="Cover letter length (words)"
        help="Target length for cover-letter text boxes."
        value={s.coverLetterDefaultWords}
        min={10}
        max={2000}
        onChange={(coverLetterDefaultWords) => set({ coverLetterDefaultWords })}
      />
      <Toggle
        label="Keep generated cover letters to one page"
        help={`Cover letter PDFs written for autofill and YOLO. Their length target is at most ${ONE_PAGE_WORDS} words, and a letter that still runs past one page is written again shorter, once; if it still doesn't fit, the upload is left for you. Off: any length.`}
        checked={s.coverLetterOnePage}
        onChange={(coverLetterOnePage) => set({ coverLetterOnePage })}
      />
    </>
  );
}

function CardList(props: {
  card: CardSpec;
  profile: object;
  unset: UnsetFields;
  change: (path: string, v: unknown) => void;
}) {
  const { card } = props;
  return (
    <Cards<object>
      title={card.title}
      items={(getPath(props.profile, card.path) as object[]) ?? []}
      make={card.make}
      help={props.unset.has(card.path) && <BlankTip />}
      onChange={(items) => props.change(card.path, items)}
      render={(item, updateItem, i) => {
        const set = (path: string, v: unknown) => updateItem((it) => setPath(it, path, v));
        const field = (f: FieldSpec) => renderField(f, item, set, props.unset.has(`${card.path}.${i}.${f.path}`));
        return (
          <div class="form">{card.fields.map((f) => (Array.isArray(f) ? <div>{f.map(field)}</div> : field(f)))}</div>
        );
      }}
    />
  );
}
