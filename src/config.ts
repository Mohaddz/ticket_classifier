export type ClassifierMode = "local" | "live";

export function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error("DATABASE_URL is required");
  return value;
}

export function positiveInteger(value: string, name: string, max = Number.MAX_SAFE_INTEGER): number {
  const number = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return number;
}

export function envInteger(name: string, fallback: number, max?: number): number {
  return positiveInteger(process.env[name] ?? String(fallback), name, max);
}

export function classifierMode(value = process.env.CLASSIFIER_MODE ?? "local"): ClassifierMode {
  if (value === "local" || value === "live") return value;
  throw new Error("CLASSIFIER_MODE must be local or live");
}
