const icons = {
  box: "M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  home: "M3 21V8l9-5 9 5v13z M7 21V11h10v10 M7 14h10M7 17h10",
  queue: "M9 5h11v16H4V5h4M8 3h8v4H8z M8 12h8M8 16h5",
  store: "M3 9h18l-2-6H5L3 9v2a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0V9 M5 14v7h14v-7 M9 21v-5h6v5",
  cart: "M2 3h3l3 13h11l3-9H6 M11 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0 M19 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  sheet: "M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6M9 16h6",
  truck:
    "M2 17V5h12v12H8M14 9h5l3 4v4h-2 M4 17H2 M14 17h2 M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M20 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  chart: "M4 3v17h17 M9 16v-5m5 5V5m5 11V8",
  time: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
  done: "M20 7a10 10 0 1 1-5-4 M8 11l4 4 10-11",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
  filter: "M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  arrow: "M15 6l-6 6 6 6",
  back: "M4 12h16m-7-7 7 7-7 7",
  down: "M6 9l6 6 6-6",
  close: "M6 6l12 12M6 18L18 6",
  check: "M4 12l5 5L20 6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  swap: "M3 8h17l-4-4M21 16H4l4 4",
  print: "M6 8V3h12v5M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11h1",
  save: "M4 3h12l4 4v14H4z M8 3v6h8V3M8 21v-7h8v7",
  undo: "M4 10h11a6 6 0 0 1 0 12 M10 4l-6 6 6 6",
  reset: "M4 10a9 9 0 1 1 1 7 M4 4v6h6",
  date: "M4 5h16v16H4zM4 10h16M8 3v4M16 3v4M8 14h2m4 0h2M8 17h2",
  download: "M3 15v6h18v-6M12 3v13l5-5m-5 5-5-5",
  menu: "M3 6h18M3 12h18M3 18h18",
  bell: "M5 11a7 7 0 0 1 14 0v3l2 3H3l2-3z M10 20q2 3 4 0M12 2v2",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v6M12 7v.5",
  grip: "M9 6h.1M15 6h.1M9 12h.1M15 12h.1M9 18h.1M15 18h.1",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  layers: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5 M2 16l10 5 10-5",
};
export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "grip" ? 4 : 1.8}
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
