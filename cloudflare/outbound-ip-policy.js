function ipv4Number(value){
 if(typeof value!=="string")return null;const p=value.split(".");if(p.length!==4)return null;let n=0;
 for(const part of p){if(!/^(0|[1-9][0-9]{0,2})$/.test(part))return null;const x=Number(part);if(x>255)return null;n=(n*256+x)>>>0;}return n>>>0;
}
function inRange(n,base,bits){const mask=bits===0?0:(0xffffffff<<(32-bits))>>>0;return (n&mask)===(base&mask);}
const DENY=[[0,8],[0x0a000000,8],[0x64400000,10],[0x7f000000,8],[0xa9fe0000,16],[0xac100000,12],[0xc0000000,24],[0xc0000200,24],[0xc0586300,24],[0xc0a80000,16],[0xc6120000,15],[0xc6336400,24],[0xcb007100,24],[0xe0000000,4],[0xf0000000,4]];
export function classifyOutboundAddress(address){
 const n=ipv4Number(address);if(n===null)return {valid:false,public:false,reason:"ipv4_required"};const range=DENY.find(([base,bits])=>inRange(n,base,bits));return range?{valid:true,public:false,reason:"non_public_or_reserved"}:{valid:true,public:true,reason:null};
}
export function validatePublicAddressSet(addresses,{maxAddresses=16}={}){
 if(!Array.isArray(addresses)||addresses.length<1||addresses.length>maxAddresses||!Number.isInteger(maxAddresses)||maxAddresses<1||maxAddresses>64)throw new RangeError("address set size is invalid");
 const normalized=[...new Set(addresses)];if(normalized.length!==addresses.length)throw new TypeError("duplicate DNS address");
 for(const address of normalized){const result=classifyOutboundAddress(address);if(!result.valid)throw new TypeError("DNS answer is not a supported IPv4 address");if(!result.public)throw new TypeError("DNS answer contains a non-public or reserved address");}
 return normalized.sort((a,b)=>ipv4Number(a)-ipv4Number(b));
}
