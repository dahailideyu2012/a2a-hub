const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/i;
function integer(value,name,min=0,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError(name+" is invalid");}
export async function appendAcceptanceArtifacts(db,{evidenceId,artifacts,observedAt=Math.floor(Date.now()/1000)}={}) {
  if(!db||typeof db.prepare!=="function"||typeof db.batch!=="function")throw new TypeError("D1 database is required");
  integer(evidenceId,"evidenceId",1);integer(observedAt,"observedAt");
  if(!Array.isArray(artifacts)||artifacts.length<1||artifacts.length>100)throw new RangeError("artifacts are invalid");
  const seen=new Set();
  const normalized=artifacts.map(item=>{
    if(!item||typeof item!=="object"||Array.isArray(item)||typeof item.key!=="string"||!KEY.test(item.key)||typeof item.sha256!=="string"||!SHA256.test(item.sha256))throw new TypeError("artifact identity is invalid");
    integer(item.size,"artifact size");
    if(typeof item.mediaType!=="string"||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(item.mediaType)||item.mediaType.length>128)throw new TypeError("artifact media type is invalid");
    if(seen.has(item.key))throw new TypeError("duplicate artifact key");
    seen.add(item.key);
    return {key:item.key,sha256:item.sha256.toLowerCase(),size:item.size,mediaType:item.mediaType};
  });
  const statements=normalized.map(item=>db.prepare(
    "INSERT INTO acceptance_artifacts(evidence_id,artifact_key,sha256,size_bytes,media_type,observed_at) VALUES(?,?,?,?,?,?) ON CONFLICT(evidence_id,artifact_key) DO NOTHING"
  ).bind(evidenceId,item.key,item.sha256,item.size,item.mediaType,observedAt));
  const results=await db.batch(statements);
  return {evidenceId,inserted:results.reduce((sum,result)=>sum+Number(result?.meta?.changes||0),0),artifactCount:normalized.length};
}
export async function listAcceptanceArtifacts(db,evidenceId) {
  integer(evidenceId,"evidenceId",1);
  const result=await db.prepare(
    "SELECT artifact_key,sha256,size_bytes,media_type,observed_at FROM acceptance_artifacts WHERE evidence_id=? ORDER BY artifact_key"
  ).bind(evidenceId).all();
  return (result.results||[]).map(row=>({key:row.artifact_key,sha256:row.sha256,size:row.size_bytes,mediaType:row.media_type,observedAt:row.observed_at}));
}
