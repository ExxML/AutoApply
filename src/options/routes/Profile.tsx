import { useEffect, useId, useRef } from "preact/hooks";
import { unsetFields, type UnsetFields } from "../../background/services/unsetFields";
import { availabilityWarnings } from "../../shared/availability";
import type { Profile as ProfileData } from "../../shared/types";
import {
  Cards,
  Checks,
  Combobox,
  NumberInput,
  PerName,
  Picks,
  Rank,
  SelectInput,
  TagInput,
  TextInput,
  Toggle,
  TriState,
} from "../components/controls";
import { regionsOf, sameCountry } from "../choices";
import type { CardSpec, FieldSpec, GroupSpec } from "../profileFields";
import { PAGES } from "../sections";
import { getPath, save, setPath, useProfile, useStored } from "../store";

/**
 * A field's help, shown while its label is pointed at or it is being filled in (styles.css). For a blank field YOLO
 * won't answer for, it also puts a dot on the label and says so.
 */
function Tip({ help, blank }: { help?: string; blank: boolean }) {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  // Read out with the field, whichever control it is.
  useEffect(() => {
    const field = tip.current!.closest(".field, .cards");
    const control = field?.querySelector("input, select, textarea, [role=radiogroup], button");
    control?.setAttribute("aria-describedby", [help && `${id}-help`, blank && `${id}-blank`].filter(Boolean).join(" "));
    return () => control?.removeAttribute("aria-describedby");
  }, [help, blank]);
  return (
    <span class="tip" role="tooltip" ref={tip}>
      {help && <span id={`${id}-help`}>{help}</span>}
      {blank && (
        <span class="blank-tip" id={`${id}-blank`}>
          This field is blank. If an application requires this, YOLO marks it Blocked instead of guessing.
        </span>
      )}
    </span>
  );
}

/** The help as shown. The AI is given the original (unsetFields.ts), so the page's new name is put in here. */
const shown = (help: string) => help.replace("Behavior's", `${PAGES.behavior}'s`);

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
      {(f.help || blank) && <Tip help={shown(f.help)} blank={blank} />}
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
    case "perName":
      return (
        <PerName
          label={f.label}
          help={help}
          names={f.names(obj as ProfileData)}
          value={(v as Record<string, string>) ?? {}}
          options={f.options}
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

/** A group's fields in their panels, saved as they are filled in. */
export function ProfilePanels({ spec }: { spec: GroupSpec }) {
  const [profile, update] = useProfile();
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
  const panels: { title?: string; items: typeof spec.items }[] = [];
  for (const item of spec.items) {
    const title = spec.panels?.[item.path];
    if (title || !panels.length) panels.push({ title, items: [] });
    panels.at(-1)!.items.push(item);
  }
  return (
    <>
      {panels.map(({ title, items }) => (
        <div class="panel-box" key={items[0].path}>
          {title && <h2>{title}</h2>}
          <div class="form">
            {items.map((item) =>
              "card" in item ? (
                <CardList card={item} profile={profile} unset={unset} change={change} />
              ) : (
                (!item.when || item.when(profile)) &&
                renderField(item, profile, change, unset.has(item.path), warnings[item.path])
              ),
            )}
            {spec.id === "essayGuidance" && <EssayLength />}
          </div>
        </div>
      ))}
    </>
  );
}

export function Profile({ spec }: { spec: GroupSpec }) {
  return (
    <section class="panels profile">
      <h1>{spec.title}</h1>
      <p class="intro">
        {spec.intro}
        {spec.id === "essayGuidance" && (
          <>
            {" "}
            The cover letter template and length are in <a href="#/documents">Documents</a>.
          </>
        )}
      </p>
      <ProfilePanels spec={spec} />
    </section>
  );
}

function EssayLength() {
  const s = useStored("settings");
  if (!s) return <p>Loading…</p>;
  return (
    <NumberInput
      label="Essay length (words)"
      help="Target length when a question gives no limit."
      value={s.essayDefaultWords}
      min={10}
      max={2000}
      onChange={(essayDefaultWords) => void save({ settings: { ...s, essayDefaultWords } })}
    />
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
      help={props.unset.has(card.path) && <Tip blank />}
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
