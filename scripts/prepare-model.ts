import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { localModelId, localModelRevision } from "../src/classifier/classifier";

const assets = ["config.json", "tokenizer_config.json", "tokenizer.json", "onnx/model_quantized.onnx"];
const root = join(process.env.LOCAL_MODEL_PATH ?? "models", localModelId);
for (const asset of assets) {
  const path = join(root, asset);
  if (await Bun.file(path).exists()) continue;

  const response = await fetch(`https://huggingface.co/${localModelId}/resolve/${localModelRevision}/${asset}`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Unable to download ${asset} (HTTP ${response.status})`);

  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.download`;
  await Bun.write(temporary, response);
  await rename(temporary, path);
}
console.log(`Prepared XtremeDistil at ${root}`);
