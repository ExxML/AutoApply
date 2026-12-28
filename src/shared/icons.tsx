/** 24×24 line drawings: one per settings page, and the popup's gear. */
const PATHS = {
  setup: "M9 6h12M9 12h12M9 18h12M3 6l1.2 1.2L6.5 5M3 12l1.2 1.2L6.5 11M3 18l1.2 1.2L6.5 17",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 20c1-4 4.5-5 8-5s7 1 8 5",
  documents: "M6 3h8l4 4v14H6ZM14 3v4h4M9 12h6M9 16h6",
  saved: "M6 3h12v18l-6-4-6 4Z",
  behavior: "M4 20l1-4L16 5l3 3L8 19ZM13.5 7.5l3 3",
  yolo: "M13 2 5 14h6l-1 8 8-12h-6Z",
  ai: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM19 16v5M16.5 18.5h5",
  applications: "M3 8h18v12H3ZM9 8V4h6v4M3 13h18",
  guide: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.8v0",
  data: "M12 3c4.5 0 8 1.2 8 3s-3.5 3-8 3-8-1.2-8-3 3.5-3 8-3ZM4 6v12c0 1.8 3.5 3 8 3s8-1.2 8-3V6M4 12c0 1.8 3.5 3 8 3s8-1.2 8-3",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM10.3 3.75h3.4l.5 2.6 1.6.9 2.5-.9 1.7 3-2 1.7v1.9l2 1.7-1.7 3-2.5-.9-1.6.9-.5 2.6h-3.4l-.5-2.6-1.6-.9-2.5.9-1.7-3 2-1.7v-1.9l-2-1.7 1.7-3 2.5.9 1.6-.9Z",
};

/** Decorative: whatever holds it carries the name. */
export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
