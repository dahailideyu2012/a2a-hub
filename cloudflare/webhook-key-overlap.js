const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const time=n=>Number.isSafeInteger(n)&&n>=0;
/** Evaluates key-id overlap only; it never reads or compares secret material. */
export function evaluateWebhookKeyOverlap({activeKeyId,previousKeyId=null,presentedKeyId,now,previousValidUntil=null}={}) {
 if(typeof activeKeyId!=="string"||!ID.test(activeKeyId)||typeof presentedKeyId!=="string"||!ID.test(presentedKeyId)||
    (previousKeyId!==null&&(typeof previousKeyId!=="string"||!ID.test(previousKeyId)))||
    !time(now)||(previousValidUntil!==null&&!time(previousValidUntil))||
    (previousKeyId!==null&&previousKeyId===activeKeyId))
  return Object.freeze({accepted:false,reason:"input_invalid"});
 if(presentedKeyId===activeKeyId)return Object.freeze({accepted:true,reason:"active_key"});
 if(previousKeyId!==null&&presentedKeyId===previousKeyId&&previousValidUntil!==null&&now<previousValidUntil)
  return Object.freeze({accepted:true,reason:"previous_key_grace"});
 return Object.freeze({accepted:false,reason:"key_not_accepted"});
}