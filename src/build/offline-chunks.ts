/** Static dependencies of every chunk precached by default, including non-entry UI modules. */
export type OfflineChunk = {
  fileName: string;
  imports: readonly string[];
  assets?: readonly string[];
};

export function eagerChunkAssets(chunks: readonly OfflineChunk[], deferred: ReadonlySet<string>, roots: Iterable<string>): Set<string> {
  const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
  const eager = new Set<string>();
  const visit = (file: string): void => {
    if (eager.has(file)) return;
    eager.add(file);
    const chunk = byName.get(file);
    if (!chunk) return;
    for (const imported of chunk.imports) visit(imported);
    for (const asset of chunk.assets ?? []) eager.add(asset);
  };
  for (const root of roots) visit(root);
  // Chunks outside the deferred graph already go into ASSETS. Their static imports must too.
  for (const chunk of chunks) if (!deferred.has(chunk.fileName)) visit(chunk.fileName);
  return eager;
}
