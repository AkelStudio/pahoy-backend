import { envSchema, type Config } from "./schema.js";

/** Result of validating an environment. `data` is present on success. */
export type ValidateResult =
  | { success: true; data: Config; error: null }
  | { success: false; data: null; error: string };

function formatIssues(issues: Array<{ path: (string | number)[]; message: string }>): string {
  return issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}

/**
 * Validate an environment object without throwing. Used by tests and exposed
 * per design §4.1 for programmatic checks.
 */
export function validate(
  env: NodeJS.ProcessEnv = process.env,
): ValidateResult {
  const parsed = envSchema.safeParse(env);
  if (parsed.success) {
    return { success: true, data: parsed.data, error: null };
  }
  return { success: false, data: null, error: formatIssues(parsed.error.issues) };
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Load and validate configuration from the given environment, failing fast on
 * missing/invalid keys. Returns a deeply-frozen typed object.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Readonly<Config> {
  const result = validate(env);
  if (!result.success) {
    throw new Error(`Invalid configuration: ${result.error}`);
  }
  return deepFreeze(result.data);
}

/** Application-wide frozen config, loaded once from process.env at import. */
export const config: Readonly<Config> = loadConfig();

export type { Config };
