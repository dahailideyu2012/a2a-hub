"""Real SQLite integration tests for immutable invoice reconciliation evidence."""
import sqlite3
from pathlib import Path
import pytest

ROOT=Path(__file__).resolve().parents[1]


def database():
    db=sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT/"cloudflare"/"migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES('t1','t1','Tenant',1,1)")
    return db


def test_reconciliation_ledger_is_tenant_scoped_idempotent_and_immutable():
    db=database()
    try:
        row=("t1","stripe","in-1","key-1","a"*64,"b"*64,"matched","[]",100)
        sql=("INSERT INTO billing_invoice_reconciliations(tenant_id,provider,provider_invoice_id,idempotency_key,expected_digest,provider_digest,status,discrepancies_json,created_at) "
             "VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,provider,provider_invoice_id,idempotency_key) DO NOTHING")
        assert db.execute(sql,row).rowcount==1
        assert db.execute(sql,row).rowcount==0
        assert db.execute("SELECT count(*) FROM billing_invoice_reconciliations WHERE tenant_id='t1'").fetchone()[0]==1
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(sql,("missing","stripe","in-2","key-2","a"*64,"b"*64,"matched","[]",100))
        with pytest.raises(sqlite3.IntegrityError,match="append-only"):
            db.execute("UPDATE billing_invoice_reconciliations SET status='mismatch' WHERE id=1")
        with pytest.raises(sqlite3.IntegrityError,match="append-only"):
            db.execute("DELETE FROM billing_invoice_reconciliations WHERE id=1")
        assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
    finally:
        db.close()
