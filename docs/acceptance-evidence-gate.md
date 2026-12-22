# T1728–T1732: acceptance evidence gate

Adds a pure gate evaluator requiring successful, fresh evidence for every required check and an exact 40-character HEAD SHA match. Missing/failed, stale/future-dated, and mismatched-SHA evidence are reported separately. Duplicate evidence is reduced to the newest observation per check. This is a reusable policy primitive; CI orchestration, archive/tree/byte verification and WorkBuddy attestations remain separate integration tasks.

Validation: `pytest -q tests/test_acceptance_evidence.py`.