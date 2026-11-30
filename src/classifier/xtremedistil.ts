import { env, pipeline } from "@huggingface/transformers";
import { ClassificationError, categoryRubric, localModelId, localModelRevision, localSummary, priorityRubric, type Classifier } from "./classifier";

export async function createLocalClassifier(threads?: number): Promise<Classifier> {
  env.localModelPath = process.env.LOCAL_MODEL_PATH ?? "./models";
  env.allowRemoteModels = false;
  env.useFSCache = false;

  const score = await pipeline("zero-shot-classification", localModelId, {
    device: "cpu",
    dtype: "q8",
    revision: localModelRevision,
    local_files_only: true,
    ...(threads ? { session_options: { intraOpNumThreads: threads, interOpNumThreads: threads } } : {}),
  });

  async function choose<Label extends string>(content: string, rubric: Record<Label, string>): Promise<Label> {
    const choices = Object.keys(rubric) as Label[];
    const descriptions = choices.map((label) => rubric[label]);
    const result = await score(content, descriptions, { hypothesis_template: "This support ticket describes {}." });
    const label = choices.find((choice) => rubric[choice] === result.labels[0]);
    if (!label) throw new ClassificationError("INVALID_MODEL_OUTPUT");
    return label;
  }

  return {
    async classify({ subject, body }, signal) {
      const content = `Subject: ${subject}\nBody: ${body}`;
      signal.throwIfAborted();
      const category = await choose(content, categoryRubric);
      signal.throwIfAborted();
      const priority = await choose(content, priorityRubric);
      return { category, priority, summary: localSummary };
    },
  };
}
