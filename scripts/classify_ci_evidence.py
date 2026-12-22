#!/usr/bin/env python3
"""Classify GitHub Actions workflow_run payloads; pending is never a pass."""
from __future__ import annotations
import argparse,json,re,sys
SHA=re.compile(r"^[0-9a-f]{40}$")
def classify(payload:dict,expected_sha:str|None=None)->dict:
 run=payload.get("workflow_run",payload);head=run.get("head_sha","");status=run.get("status","unknown");conclusion=run.get("conclusion")
 if not SHA.fullmatch(head):verdict,reason="BLOCKED","invalid_head_sha"
 elif expected_sha and head!=expected_sha:verdict,reason="BLOCKED","head_sha_mismatch"
 elif status!="completed":verdict,reason="BLOCKED","workflow_not_completed"
 elif conclusion=="success":verdict,reason="PASS","workflow_success"
 elif conclusion in {"cancelled","timed_out","action_required","failure","startup_failure"}:verdict,reason="BLOCKED","workflow_"+str(conclusion)
 else:verdict,reason="BLOCKED","unknown_conclusion"
 return{"head_sha":head,"run_id":run.get("id"),"workflow":run.get("name"),"status":status,"conclusion":conclusion,"verdict":verdict,"reason":reason}
def main()->int:
 p=argparse.ArgumentParser();p.add_argument("--input",required=True);p.add_argument("--expected-sha");a=p.parse_args()
 with open(a.input,encoding="utf-8")as f:payload=json.load(f)
 result=classify(payload,a.expected_sha);print(json.dumps(result,sort_keys=True));return 0 if result["verdict"]=="PASS" else 2
if __name__=="__main__":sys.exit(main())
