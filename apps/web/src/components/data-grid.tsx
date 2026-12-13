import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { Paper, TableContainer } from "@mui/material";

export function DataGrid(props: ComponentProps<typeof TableContainer> & { component?: typeof Paper; variant?: "outlined" }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const table = root.current?.querySelector("table");
    const headers = table?.tHead?.rows[0]?.cells;
    if (!table || !headers) return;
    for (const row of Array.from(table.tBodies[0]?.rows ?? [])) {
      for (const cell of Array.from(row.cells)) {
        cell.dataset.label = headers[cell.cellIndex]?.textContent ?? "";
        if (!cell.children.length && cell.textContent) {
          cell.title = cell.textContent;
          cell.tabIndex = 0;
        }
      }
    }
  });
  return <div ref={root} className="rom-grid"><TableContainer {...props} /></div>;
}
