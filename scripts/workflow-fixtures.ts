/** Readers the tests of this repository's GitHub workflows share. */

export const stepNamed = <T extends { readonly name?: string }>(
  steps: readonly T[],
  name: string,
): T | undefined => steps.find((s) => s.name === name);
