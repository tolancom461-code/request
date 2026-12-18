import { describe, expect, it } from "vitest";
import { CatalogChanges } from "../apps/api/src/catalog-changes.js";

describe("Offline catalog changes", () => {
  const rows = [{id:"one",unit:"kg"},{id:"two",unit:"box"},{id:"three",unit:"unit"}];
  it("sends only modifications and removals and recovers from a server restart", () => {
    const history = new CatalogChanges();
    const full = history.diff("user","A",rows);
    const stable = history.diff("user","A",[...rows].reverse(),full.cursor);
    expect(stable.rows).toEqual([]);
    expect(stable.cursor).toBe(full.cursor);
    const updated = [rows[2],{id:"one",unit:"g"},{id:"new",unit:"L"}];
    const changes = history.diff("user","A",updated,full.cursor);
    expect(changes.rows).toEqual(updated.slice(1));
    expect(changes.delta).toEqual({from:full.cursor,removed:["two"],total:3});
    expect(new CatalogChanges().diff("user","A",updated,changes.cursor).rows).toEqual(updated);
  });
  it("never reuses a cursor from another branch or account", () => {
    const history = new CatalogChanges();
    const {cursor} = history.diff("user","A",rows);
    expect(history.diff("user","B",rows,cursor).delta).toBeUndefined();
    expect(history.diff("other","A",rows,cursor).rows).toEqual(rows);
  });
});
