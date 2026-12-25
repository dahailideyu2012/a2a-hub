const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CURRENCY=/^[A-Z]{3}$/;
function integer(value,name,min=0,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError(name+" is invalid");}
function safeBigInt(value,name){if(value>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError(name+" exceeds safe integer range");return Number(value);}
export function quoteUsageCharge({tenantId,eventId,currency,units,unitPriceMinor,includedUnits=0,discountBps=0,taxBps=0}={}){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 if(typeof eventId!=="string"||!ID.test(eventId))throw new TypeError("eventId is invalid");
 if(typeof currency!=="string"||!CURRENCY.test(currency))throw new TypeError("currency is invalid");
 integer(units,"units");integer(unitPriceMinor,"unitPriceMinor");integer(includedUnits,"includedUnits");integer(discountBps,"discountBps",0,10000);integer(taxBps,"taxBps",0,10000);
 const billableUnits=Math.max(0,units-includedUnits);
 const subtotalMinor=safeBigInt(BigInt(billableUnits)*BigInt(unitPriceMinor),"subtotalMinor");
 const discountMinor=safeBigInt(BigInt(subtotalMinor)*BigInt(discountBps)/10000n,"discountMinor");
 const taxableMinor=subtotalMinor-discountMinor;
 const taxMinor=safeBigInt(BigInt(taxableMinor)*BigInt(taxBps)/10000n,"taxMinor");
 const totalMinor=safeBigInt(BigInt(taxableMinor)+BigInt(taxMinor),"totalMinor");
 return Object.freeze({tenantId,eventId,currency,units,includedUnits,billableUnits,unitPriceMinor,subtotalMinor,discountBps,discountMinor,taxBps,taxMinor,totalMinor});
}
export function reconcileUsageCharge({expected,incoming}={}){
 if(!expected||!incoming||typeof expected!=="object"||typeof incoming!=="object")throw new TypeError("expected and incoming quotes are required");
 for(const key of ["tenantId","eventId","currency"])if(expected[key]!==incoming[key])return {action:"reject",reason:key+"_mismatch"};
 const keys=["units","includedUnits","billableUnits","unitPriceMinor","subtotalMinor","discountBps","discountMinor","taxBps","taxMinor","totalMinor"];
 for(const key of keys)if(expected[key]!==incoming[key])return {action:"reject",reason:"amount_mismatch"};
 return {action:"accept",reason:"exact_quote_match",totalMinor:expected.totalMinor,currency:expected.currency};
}
export function aggregateUsageCharges(charges){
 if(!Array.isArray(charges)||charges.length>100000)throw new TypeError("charges are invalid");
 const seen=new Set();let currency=null,total=0,units=0;
 for(const charge of charges){
  if(!charge||typeof charge!=="object"||typeof charge.eventId!=="string"||!ID.test(charge.eventId))throw new TypeError("charge is invalid");
  if(currency===null)currency=charge.currency;else if(currency!==charge.currency)throw new TypeError("mixed currencies are not aggregatable");
  if(seen.has(charge.eventId))throw new TypeError("duplicate usage event");
  seen.add(charge.eventId);integer(charge.totalMinor,"totalMinor");integer(charge.units,"units");
  total=safeBigInt(BigInt(total)+BigInt(charge.totalMinor),"aggregate total");
  units=safeBigInt(BigInt(units)+BigInt(charge.units),"aggregate units");
 }
 return Object.freeze({currency,events:charges.length,units,totalMinor:total});
}
