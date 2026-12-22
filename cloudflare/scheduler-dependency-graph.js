const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const MAX_DEPTH = 20;
const MAX_NODES = 200;

function validateOptions(taskKey, { maxDepth, maxNodes }) {
  if (typeof taskKey !== "string" || !TASK_KEY.test(taskKey)) {
    throw new TypeError("taskKey is invalid");
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > MAX_DEPTH) {
    throw new RangeError("maxDepth is invalid");
  }
  if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > MAX_NODES) {
    throw new RangeError("maxNodes is invalid");
  }
}

/**
 * Read a bounded dependency subgraph rooted at taskKey.
 * The projection deliberately excludes payloads, descriptions and lease credentials.
 */
export async function getAutomationTaskDependencyGraph(db, taskKey, {
  maxDepth = 8,
  maxNodes = 100,
} = {}) {
  validateOptions(taskKey, { maxDepth, maxNodes });

  const result = await db.prepare(
    "WITH RECURSIVE dependency_walk(task_key,depth,path) AS (" +
    "SELECT task_key,0,json_array(task_key) FROM automation_tasks WHERE task_key=? " +
    "UNION ALL " +
    "SELECT CAST(dep.value AS TEXT),walk.depth+1,json_insert(walk.path,'$[#]',dep.value) " +
    "FROM dependency_walk walk " +
    "JOIN automation_tasks parent ON parent.task_key=walk.task_key " +
    "JOIN json_each(parent.dependency_keys_json) dep " +
    "WHERE walk.depth<? " +
    "AND NOT EXISTS (SELECT 1 FROM json_each(walk.path) visited WHERE visited.value=dep.value) " +
    "ORDER BY 2 ASC,1 ASC " +
    "LIMIT ?" +
    ") " +
    "SELECT walk.task_key,walk.depth,t.lane,t.status,t.priority,t.attempt_count,t.max_attempts, " +
    "t.available_at,t.created_at,t.updated_at,t.completed_at,t.last_error_code,t.dependency_keys_json " +
    "FROM dependency_walk walk LEFT JOIN automation_tasks t ON t.task_key=walk.task_key " +
    "ORDER BY walk.depth,walk.task_key"
  ).bind(taskKey, maxDepth, maxNodes + 1).all();

  const rows = result.results || [];
  const truncated = rows.length > maxNodes;
  const nodes = rows.slice(0, maxNodes).map((row) => {
    let dependencyKeys = [];
    try {
      const parsed = JSON.parse(row.dependency_keys_json || "[]");
      if (Array.isArray(parsed)) dependencyKeys = parsed.filter((key) => typeof key === "string" && TASK_KEY.test(key));
    } catch {
      dependencyKeys = [];
    }
    const errorCode = typeof row.last_error_code === "string" && /^[a-z0-9_:-]{1,80}$/i.test(row.last_error_code)
      ? row.last_error_code
      : null;
    return {
      taskKey: row.task_key,
      depth: Number(row.depth),
      exists: row.status !== null && row.status !== undefined,
      lane: row.lane ?? null,
      status: row.status ?? "missing",
      priority: row.priority ?? null,
      attemptCount: row.attempt_count ?? null,
      maxAttempts: row.max_attempts ?? null,
      availableAt: row.available_at ?? null,
      createdAt: row.created_at ?? null,
      updatedAt: row.updated_at ?? null,
      completedAt: row.completed_at ?? null,
      lastErrorCode: errorCode,
      dependencyKeys,
    };
  });

  return {
    rootTaskKey: taskKey,
    found: nodes.length > 0 && nodes[0].taskKey === taskKey && nodes[0].exists,
    maxDepth,
    maxNodes,
    truncated,
    nodes,
  };
}

export { MAX_DEPTH, MAX_NODES };
