import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import uuid4

import psycopg
from src.repositories import replica
from src.repositories.database import one, pool
from src.validators.fields import ApiError


@unittest.skipUnless(os.getenv("REPLICA_ROUTING_TEST")=="1","requires disposable loopback primary and standby")
class PhysicalReplica(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        for key in ("DATABASE_URL","DATABASE_READ_URL"):
            url=urlsplit(os.environ[key])
            if url.hostname!="127.0.0.1" or not url.path.endswith("_test"):
                raise RuntimeError("Replica tests require disposable loopback test databases")
        replica.validate()
        with pool(True).connection() as db:
            if not one(db,"SELECT pg_is_in_recovery() running")["running"]:
                raise RuntimeError("Test replica must be a physical standby")

    @classmethod
    def tearDownClass(cls):
        for replica_flag in (True,False):
            pool(replica_flag).close()
        pool().close()
        pool.cache_clear()

    def setUp(self):
        replica._blocked=0
        replica._fallback_times.clear()

    def test_fresh_and_explicit_primary(self):
        with pool().connection() as writer:
            with pool(True).connection() as r:
                for _ in range(100):
                    if replica.probe(r,replica.fence(writer))[0]=="ready":
                        break
                    time.sleep(.02)
            ctx=SimpleNamespace(db=writer,primary_only=False)
            state=lambda c:one(c.db,"SELECT pg_is_in_recovery() recovery,current_setting('transaction_read_only') readonly")
            self.assertEqual(replica.read(ctx,state),dict(recovery=True,readonly="on"))
            ctx.primary_only=True
            self.assertFalse(replica.read(ctx,state)["recovery"])
            self.assertEqual(replica.health(writer)["replica"],"ready")

    def test_fallback_sees_committed_data_and_is_read_only(self):
        key=uuid4()
        with pool(True).connection() as r:
            r.execute("SELECT pg_wal_replay_pause()")
            try:
                with pool().connection() as w:
                    w.execute('INSERT INTO "Department"(id,name) VALUES (%s,%s)',(key,"Routing "+str(key)))
                    w.commit()
                    ctx=SimpleNamespace(db=w,primary_only=False)
                    self.assertEqual(replica.read(ctx,lambda c:one(c.db,'SELECT id,current_setting(\'transaction_read_only\') readonly FROM "Department" WHERE id=%s',(key,))),dict(id=key,readonly="on"))
            finally:
                r.execute("SELECT pg_wal_replay_resume()")
                with pool().connection() as w:
                    w.execute('DELETE FROM "Department" WHERE id=%s',(key,))

    def test_circuit_and_shared_fallback_limit(self):
        with pool().connection() as first,pool().connection() as second,pool().connection() as writer:
            first.execute("SELECT pg_advisory_xact_lock(1695233701,1)")
            second.execute("SELECT pg_advisory_xact_lock(1695233701,2)")
            ctx=SimpleNamespace(db=writer,primary_only=False)
            with patch.object(replica,"probe",side_effect=psycopg.OperationalError("offline")) as probe:
                for _ in range(2):
                    with self.assertRaises(ApiError) as blocked:
                        replica.read(ctx,lambda c:one(c.db,"SELECT 1"))
                    self.assertEqual(blocked.exception.status,503)
                self.assertEqual(probe.call_count,1)

