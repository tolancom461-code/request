export type BranchNames = { nameAr: string; nameEn?: string | null; nameUr?: string | null };

export function branchName(branch: BranchNames, language: string) {
  if (language.startsWith("ur")) return branch.nameUr || branch.nameEn || branch.nameAr;
  if (language.startsWith("en")) return branch.nameEn || branch.nameAr;
  return branch.nameAr;
}
