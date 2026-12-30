import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

/** "-" lets an agent pipe a JSON document without a project-local scratch file. */
export async function jsonInput(file: string, limit = Infinity): Promise<string> {
  if (file !== "-") {
    const path = resolve(file);
    if (Number.isFinite(limit)) {
      const info = await stat(path);
      if (!info.isFile() || info.size > limit) throw new Error("--locale-file 需要不超过 16 KiB 的 JSON 文件");
    }
    return (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  }
  if (process.stdin.isTTY) throw new Error("请将 JSON 通过标准输入管道传入，或指定文件路径");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) throw new Error("--locale-file 需要不超过 16 KiB 的 JSON 文件");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, "");
}
