const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function plain(v){return !!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);}
function integer(v,n,min=0,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export function selectFairDispatchBatch({candidates,tenantWeights={},currentScores={},now,limit=100,maxCandidates=10000}={}){
 if(!Array.isArray(candidates)||candidates.length>maxCandidates)throw new TypeError("candidates are invalid");
 if(!plain(tenantWeights)||!plain(currentScores))throw new TypeError("tenant scheduling maps are invalid");
 integer(now,"now");integer(limit,"limit",1,1000);integer(maxCandidates,"maxCandidates",1,10000);
 for(const [tenant,weight] of Object.entries(tenantWeights)){if(!ID.test(tenant))throw new TypeError("tenant weight key is invalid");integer(weight,"tenant weight",1,100);}
 for(const [tenant,score] of Object.entries(currentScores)){if(!ID.test(tenant))throw new TypeError("tenant score key is invalid");if(!Number.isSafeInteger(score)||score< -1000000||score>1000000)throw new RangeError("tenant score is invalid");}
 const queues=new Map();
 for(const task of candidates){
  if(!plain(task)||!ID.test(task.tenantId||"")||!ID.test(task.taskId||""))continue;
  try{integer(task.enqueuedAt,"enqueuedAt");integer(task.priority??0,"priority",0,100);integer(task.attempts??0,"attempts",0,1000);
   if(task.state!=="queued"||task.dependenciesReady!==true||task.availableAt!==undefined&&(!Number.isSafeInteger(task.availableAt)||task.availableAt>now))continue;
   if(task.enqueuedAt>now||task.leaseExpiresAt!==undefined&&(!Number.isSafeInteger(task.leaseExpiresAt)||task.leaseExpiresAt>now))continue;
   if(!queues.has(task.tenantId))queues.set(task.tenantId,[]);queues.get(task.tenantId).push(task);
  }catch{/* malformed entries fail closed */}
 }
 for(const q of queues.values())q.sort((a,b)=>(b.priority??0)-(a.priority??0)||a.enqueuedAt-b.enqueuedAt||a.taskId.localeCompare(b.taskId,"en"));
 const tenants=[...queues.keys()].sort(),weights=new Map(),scores=new Map();
 for(const tenant of tenants){weights.set(tenant,Object.hasOwn(tenantWeights,tenant)?tenantWeights[tenant]:1);scores.set(tenant,Object.hasOwn(currentScores,tenant)?currentScores[tenant]:0);}
 const selected=[];
 while(selected.length<limit&&tenants.some(t=>queues.get(t).length>0)){
  const active=tenants.filter(t=>queues.get(t).length>0),totalWeight=active.reduce((sum,t)=>sum+weights.get(t),0);
  for(const tenant of active)scores.set(tenant,scores.get(tenant)+weights.get(tenant));
  let winner=active[0];for(const tenant of active.slice(1))if(scores.get(tenant)>scores.get(winner)||scores.get(tenant)===scores.get(winner)&&tenant<winner)winner=tenant;
  scores.set(winner,scores.get(winner)-totalWeight);selected.push(queues.get(winner).shift().taskId);
 }
 return Object.freeze({taskIds:Object.freeze(selected),nextScores:Object.freeze(Object.fromEntries(tenants.map(t=>[t,scores.get(t)])))});
}