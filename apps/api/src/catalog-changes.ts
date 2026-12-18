import { createHash } from "node:crypto";

const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A bounded, disposable index of item digests. A restart, another replica or a
// cursor from a different user/branch simply results in a complete snapshot.
export class CatalogChanges {
  private readonly history = new Map<string, { actor:string; branch:string; hashes:Map<string,string> }>();

  diff<T extends {id:string}>(actor:string, branch:string, rows:T[], cursor?:string) {
    const hashes = new Map(rows.map(row => [row.id, fingerprint(row)]));
    const next = fingerprint([actor,branch,[...hashes].sort(([a],[b]) => a.localeCompare(b))]);
    const before = cursor ? this.history.get(cursor) : undefined;
    this.history.delete(next);
    this.history.set(next, {actor,branch,hashes});
    if (this.history.size > 96) this.history.delete(this.history.keys().next().value!);
    if (!before || before.actor !== actor || before.branch !== branch) return {cursor:next, rows};
    return {
      cursor:next,
      rows:rows.filter(row => before.hashes.get(row.id) !== hashes.get(row.id)),
      delta:{from:cursor, removed:[...before.hashes.keys()].filter(id => !hashes.has(id)), total:rows.length},
    };
  }
}
