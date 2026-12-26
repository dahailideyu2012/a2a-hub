import test from "node:test";
import assert from "node:assert/strict";
import {evaluateWebhookKeyOverlap as evaluate} from "./webhook-key-overlap.js";
const base={activeKeyId:"key-new",previousKeyId:"key-old",presentedKeyId:"key-old",now:100,previousValidUntil:200};
test("accepts active key and previous key inside grace",()=>{assert.equal(evaluate({...base,presentedKeyId:"key-new"}).reason,"active_key");assert.equal(evaluate(base).reason,"previous_key_grace");});
test("rejects previous key at expiry and unknown key",()=>{assert.equal(evaluate({...base,now:200}).reason,"key_not_accepted");assert.equal(evaluate({...base,presentedKeyId:"other"}).accepted,false);});
test("rejects malformed and colliding key identifiers",()=>assert.equal(evaluate({...base,previousKeyId:"key-new"}).reason,"input_invalid"));