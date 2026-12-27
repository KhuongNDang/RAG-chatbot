import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.ts";
import { loadSources } from "./sources.ts";

// Gets the documents from where they are published, so they never have to be in the repository.
await mkdir(config.documentsDir, { recursive: true });
for (const { file, url, sha256 } of await loadSources()) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${url}: ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  const found = createHash("sha256").update(data).digest("hex");
  if (found !== sha256) {
    throw new Error(`${url} has changed. Check the new version, then set its sha256 in sources.json to ${found}`);
  }
  await writeFile(path.join(config.documentsDir, file), data);
  console.log(`Downloaded ${file}`);
}
