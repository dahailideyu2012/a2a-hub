function integer(value,name,min=0,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError(name+" is invalid");}
function identity(value,name){if(typeof value!=="string"||!value.trim()||value.length>256)throw new TypeError(name+" is invalid");}
function denied(reason){return Object.freeze({allowed:false,reason});}
export function evaluateSchedulerLeaseRenewal({status,owner,token,generation,expectedOwner,expectedToken,expectedGeneration,leaseExpiresAt,now,extensionSeconds,maxExtensionSeconds=300,maxLeaseSeconds=900}={}){
 if(status!=="leased")return denied("not_leased");
 for(const [value,name] of [[owner,"owner"],[token,"token"],[expectedOwner,"expectedOwner"],[expectedToken,"expectedToken"]])identity(value,name);
 integer(generation,"generation",1);integer(expectedGeneration,"expectedGeneration",1);integer(leaseExpiresAt,"leaseExpiresAt");integer(now,"now");
 integer(extensionSeconds,"extensionSeconds",1,3600);integer(maxExtensionSeconds,"maxExtensionSeconds",1,3600);integer(maxLeaseSeconds,"maxLeaseSeconds",1,86400);
 if(owner!==expectedOwner||token!==expectedToken)return denied("lease_owner_or_token_mismatch");
 if(generation!==expectedGeneration)return denied("generation_mismatch");
 if(leaseExpiresAt<=now)return denied("lease_expired");
 if(extensionSeconds>maxExtensionSeconds)return denied("extension_exceeds_policy");
 const cap=now+maxLeaseSeconds;if(!Number.isSafeInteger(cap))throw new RangeError("lease cap is invalid");
 const nextExpiry=Math.min(leaseExpiresAt+extensionSeconds,cap);
 if(!Number.isSafeInteger(nextExpiry))throw new RangeError("next lease expiry is invalid");
 if(nextExpiry<=leaseExpiresAt)return denied("maximum_lease_horizon_reached");
 if(generation===Number.MAX_SAFE_INTEGER)throw new RangeError("generation exhausted");
 return Object.freeze({allowed:true,reason:"renew",leaseExpiresAt:nextExpiry,nextGeneration:generation+1});
}
export function authorizeSchedulerLeaseCompletion({status,owner,token,generation,expectedOwner,expectedToken,expectedGeneration,leaseExpiresAt,now}={}){
 if(status!=="leased")return denied("not_leased");
 identity(owner,"owner");identity(token,"token");identity(expectedOwner,"expectedOwner");identity(expectedToken,"expectedToken");
 integer(generation,"generation",1);integer(expectedGeneration,"expectedGeneration",1);integer(leaseExpiresAt,"leaseExpiresAt");integer(now,"now");
 if(owner!==expectedOwner||token!==expectedToken)return denied("lease_owner_or_token_mismatch");
 if(generation!==expectedGeneration)return denied("generation_mismatch");
 if(leaseExpiresAt<=now)return denied("lease_expired");
 return Object.freeze({allowed:true,reason:"current_lease_owner"});
}
