const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function plain(v){return v!==null&&typeof v==="object"&&!Array.isArray(v);}
function copy(v){return JSON.parse(JSON.stringify(v));}
function validId(v){return typeof v==="string"&&ID.test(v);}
function normalizeCapability(v){
 if(!plain(v)||!validId(v.id))throw new TypeError("capability id is invalid");
 const encoded=JSON.stringify(v);if(encoded.length>8192)throw new RangeError("capability exceeds 8 KiB");
 return copy(v);
}
export function applyCapabilityDelta(current,delta){
 if(!plain(current)||!Number.isSafeInteger(current.revision)||current.revision<0||!Array.isArray(current.capabilities))throw new TypeError("current snapshot is invalid");
 if(!plain(delta)||!Number.isSafeInteger(delta.baseRevision)||!Number.isSafeInteger(delta.revision)||delta.revision<1)throw new TypeError("delta revision is invalid");
 const snapshot={revision:current.revision,capabilities:current.capabilities.map(normalizeCapability)};
 if(delta.revision<=current.revision)return {applied:false,reason:"stale_revision",snapshot};
 if(delta.baseRevision!==current.revision)return {applied:false,reason:"base_revision_mismatch",snapshot};
 if(delta.revision<=delta.baseRevision)throw new RangeError("revision must advance");
 const upserts=delta.upsert??[],removals=delta.remove??[];
 if(!Array.isArray(upserts)||!Array.isArray(removals)||upserts.length>500||removals.length>500)throw new RangeError("delta size is invalid");
 const next=new Map(snapshot.capabilities.map(x=>[x.id,x]));
 const seen=new Set();
 for(const raw of upserts){const item=normalizeCapability(raw);if(seen.has(item.id))throw new TypeError("duplicate capability change");seen.add(item.id);next.set(item.id,item);}
 for(const id of removals){if(!validId(id)||seen.has(id))throw new TypeError("capability removal is invalid");seen.add(id);next.delete(id);}
 return {applied:true,reason:null,snapshot:{revision:delta.revision,capabilities:[...next.values()].sort((a,b)=>a.id.localeCompare(b.id))},removed:removals.slice().sort()};
}
