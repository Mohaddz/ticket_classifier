import type { ClassifierMode } from "../config";
import type { Classifier } from "./classifier";
import { createLiveClassifier } from "./groundhog";

export async function loadClassifier(mode: ClassifierMode): Promise<Classifier> {
  if (mode === "local") {
    const { createLocalClassifier } = await import("./xtremedistil");
    return createLocalClassifier();
  }

  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is required in live mode");
  return createLiveClassifier(key);
}
