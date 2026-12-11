import { readFile } from "node:fs/promises";
import { CliError } from "./errors.js";

export async function readDescription(text?: string, file?: string): Promise<string | undefined> {
  if (text !== undefined && file !== undefined) throw new CliError("--description and --description-file are mutually exclusive");
  if (file === undefined) return text;
  try {
    if (file !== "-") return await readFile(file, "utf8");
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    throw new CliError(`Cannot read description input: ${error instanceof Error ? error.message : String(error)}`);
  }
}
