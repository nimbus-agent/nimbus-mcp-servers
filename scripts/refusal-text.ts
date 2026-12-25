/**
 * Whether an `isError` result is the consent kit's own refusal (`refused` in
 * `shared/consent-kit/record.ts`), which a test reads as an answer, and not a tool that failed.
 */
export function isRefusalText(text: string | undefined): boolean {
  return text?.startsWith('{"ok":false,"error":') === true;
}
