import importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location("classifier",Path(__file__).parents[1]/"scripts"/"classify_ci_evidence.py")
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
SHA="a"*40
def test_success_requires_completed_exact_head():
 assert module.classify({"head_sha":SHA,"status":"completed","conclusion":"success"},SHA)["verdict"]=="PASS"
def test_queued_cancelled_and_mismatched_sha_are_blocked():
 assert module.classify({"head_sha":SHA,"status":"queued","conclusion":None},SHA)["reason"]=="workflow_not_completed"
 assert module.classify({"head_sha":SHA,"status":"completed","conclusion":"cancelled"},SHA)["verdict"]=="BLOCKED"
 assert module.classify({"head_sha":"b"*40,"status":"completed","conclusion":"success"},SHA)["reason"]=="head_sha_mismatch"
