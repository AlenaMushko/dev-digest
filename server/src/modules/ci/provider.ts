/** Provider → repository secret name; only providers the runner can use have one (AC-94). */
const SECRET_NAMES: Record<string, string> = {
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
};

export function providerSecretName(provider: string): string | null {
  return Object.hasOwn(SECRET_NAMES, provider) ? SECRET_NAMES[provider]! : null;
}
