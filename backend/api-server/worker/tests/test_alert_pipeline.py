"""PostgreSQL Alert evidence tests. Expectations are manually specified flows."""
from datetime import datetime, timedelta, timezone
import json
import os
import unittest
from uuid import uuid4

from alerts.alert_pipeline import save_alerts, _fingerprint, POLICY
from common.frozen_input import InputExecution, StaleExecution
from tests import test_frozen_input_postgres as fixtures


@unittest.skipUnless(os.environ.get("AML_TEST_DOCKER"), "AML_TEST_DOCKER is required")
class AlertPostgresTests(unittest.TestCase):
    docker = classmethod(fixtures.FrozenInputPostgresTests.docker.__func__)
    setUpClass = classmethod(fixtures.FrozenInputPostgresTests.setUpClass.__func__)

    def setUp(self):
        fixtures.FrozenInputPostgresTests.setUp(self)
        self.admin.execute("TRUNCATE review.alerts CASCADE")
        self.admin.execute("INSERT INTO core.users(username,name,role,password_hash) VALUES(%s,'Test L1','STAFF','test-hash')", (uuid4().hex,))
        self.admin.execute("UPDATE analysis.jobs SET current_stage='ALERTS',threshold_value=.7,analysis_cutoff_at='2022-09-03 09:00+09' WHERE job_id=%s", (self.job,))
        self.context = self.admin.execute("SELECT tx_id FROM analysis.input_transactions WHERE run_id=%s AND input_role='CONTEXT'", (self.run,)).fetchone()[0]
        self.a,self.b,self.c,self.d,self.e = [uuid4() for _ in range(5)]
        for key,source,dest,time in ((self.ids[0],self.a,self.b,'2022-09-02 23:30+09'),
                                    (self.ids[1],self.c,self.d,'2022-09-02 10:00+09'),
                                    (self.ids[2],self.e,self.a,'2022-09-02 22:00+09'),
                                    (self.context,self.b,self.e,'2022-09-03 00:15+09')):
            self.admin.execute("UPDATE analysis.input_transactions SET from_account_id=%s,to_account_id=%s,occurred_at=%s,business_date=%s::timestamptz AT TIME ZONE 'Asia/Seoul' WHERE run_id=%s AND tx_id=%s",
                               (source,dest,time,time,self.run,key))
        self.template = self.admin.execute("SELECT to_jsonb(i) FROM analysis.input_transactions i WHERE run_id=%s AND tx_id=%s",(self.run,self.context)).fetchone()[0]
        self.admin.execute("DELETE FROM analysis.input_transactions WHERE run_id=%s AND tx_id=%s",(self.run,self.context))
        for key,score in zip(self.ids,(.9,.1,.9)):
            self.admin.execute("INSERT INTO analysis.scores(type_class,tx_id,p_laundering,p_0,p_1,p_2,p_3,p_4,p_5,p_6,p_7,p_8,run_id) VALUES(%s,%s,%s,1,0,0,0,0,0,0,0,0,%s)", (0,key,score,self.run))
        self.coverage(self.run,False)

    def coverage(self,run,complete):
        for day in ('2022-09-01','2022-09-02','2022-09-03','2022-09-04'):
            ok = day=='2022-09-02' or (day=='2022-09-03' and complete)
            self.admin.execute("INSERT INTO analysis.input_coverage VALUES(%s,%s,%s,%s) ON CONFLICT(run_id,business_date) DO UPDATE SET complete=excluded.complete,row_count=excluded.row_count",(run,day,ok,2 if ok else 0))

    def plans(self):
        return [json.loads(payload) for payload, in self.admin.execute(
            'SELECT payload FROM analysis.alert_plans WHERE run_id=%s ORDER BY plan_key', (self.run,))]

    def publish(self, evidence):
        """Stand in for the Spring publisher: one OPEN Alert at version 1 of this run."""
        user = self.admin.execute('SELECT min(user_id) FROM core.users').fetchone()[0]
        alert = self.admin.execute('INSERT INTO review.alerts(assignee_id,created_at,assigned_at)'
                                   ' VALUES(%s,now(),now()) RETURNING alert_id', (user,)).fetchone()[0]
        self.admin.execute('INSERT INTO review.alert_versions(alert_id,version,run_id,fingerprint,evidence,published_at)'
                           ' VALUES(%s,1,%s,%s,%s::jsonb,now())', (alert, self.run, _fingerprint(evidence), json.dumps(evidence)))
        self.admin.execute('UPDATE review.alerts SET published_version=1 WHERE alert_id=%s', (alert,))
        for member in evidence['transactions']:  # the publisher's member index of the version
            self.admin.execute("INSERT INTO review.alert_transactions VALUES(%s,1,%s,%s,'[]',NULL)",
                               (alert, member['txId'], member['role']))
        seq = self.admin.execute('UPDATE analysis.runs SET input_seq=coalesce(input_seq,nextval(\'analysis.input_seq\'))'
                                 ' WHERE run_id=%s RETURNING input_seq', (self.run,)).fetchone()[0]
        self.admin.execute('INSERT INTO analysis.alert_origin_ledger VALUES(%s,1,%s,NULL)', (alert, seq))
        self.admin.execute("DELETE FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'", (self.run,))
        self.admin.execute('DELETE FROM analysis.alert_plans WHERE run_id=%s', (self.run,))
        return alert

    def artifact(self):
        return json.loads(self.admin.execute("SELECT artifact FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'", (self.run,)).fetchone()[0])

    def test_restricted_worker_prepares_without_modifying_business_state(self):
        before = self.admin.execute('SELECT user_id,last_assigned_at FROM core.users ORDER BY user_id').fetchall()
        with self.psycopg.connect(**dict(self.connect_args,user=self.worker_user,password=self.worker_password)) as writer:
            save_alerts(writer,self.execution)
            for statement in ("UPDATE core.users SET last_assigned_at=now()", "DELETE FROM review.alerts", "DELETE FROM review.alert_versions", "DELETE FROM review.events"):
                with self.assertRaises(self.psycopg.errors.InsufficientPrivilege): writer.execute(statement)
        plan, = self.plans()
        self.assertEqual(plan['action'],'NEW')
        self.assertEqual(plan['evidence']['policyVersion'],'block-pin-3')
        self.assertEqual([w['kind'] for w in plan['evidence']['witnesses']],['PASS'])
        self.assertEqual(plan['evidence']['contextQuery']['focalAccounts'],[])
        self.assertEqual(self.admin.execute('SELECT count(*) FROM review.alerts').fetchone()[0],0)
        self.assertEqual(before,self.admin.execute('SELECT user_id,last_assigned_at FROM core.users ORDER BY user_id').fetchall())

    def test_context_members_need_the_context_score(self):
        # ids[1] becomes c -> b at 10:00, within ±24h of the core's a -> b at 23:30, below the seed bars.
        self.admin.execute("UPDATE analysis.input_transactions SET to_account_id=%s WHERE run_id=%s AND tx_id=%s",
                           (self.b, self.run, self.ids[1]))
        for score, expected in ((.05, ['CONTEXT']), (.005, [])):
            with self.subTest(score=score):
                self.admin.execute("DELETE FROM analysis.alert_plans WHERE run_id=%s", (self.run,))
                self.admin.execute("DELETE FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'", (self.run,))
                self.admin.execute("UPDATE analysis.scores SET p_laundering=%s WHERE run_id=%s AND tx_id=%s",
                                   (score, self.run, self.ids[1]))
                save_alerts(self.admin, self.execution)
                plan, = self.plans()
                roles = {m['txId']: m['role'] for m in plan['evidence']['transactions']}
                self.assertEqual([roles[k] for k in roles if k == self.ids[1]], expected)
                self.assertEqual(sorted(k for k, r in roles.items() if r != 'CONTEXT'), sorted([self.ids[0], self.ids[2]]))

    def test_payload_checksum_and_manifest_cover_every_operation(self):
        import hashlib
        save_alerts(self.admin,self.execution)
        aggregate = hashlib.sha256()
        for key, checksum, payload in self.admin.execute('SELECT plan_key,plan_digest,payload FROM analysis.alert_plans WHERE run_id=%s ORDER BY plan_key',(self.run,)):
            self.assertEqual(checksum,hashlib.sha256(payload.encode()).hexdigest())
            aggregate.update(f'{key}:{checksum}\n'.encode())
        artifact = json.loads(self.admin.execute("SELECT artifact FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'",(self.run,)).fetchone()[0])
        self.assertEqual(artifact['planDigest'],aggregate.hexdigest())
        self.assertEqual(artifact['publication'],'PREPARED')

    def test_retry_preserves_plan_and_updates_execution_fence(self):
        save_alerts(self.admin,self.execution)
        before = self.plans()
        execution = InputExecution(self.job,self.run,uuid4())
        self.admin.execute('UPDATE analysis.jobs SET execution_id=%s WHERE job_id=%s',(execution.execution_id,self.job))
        from unittest.mock import patch
        with patch('alerts.alert_pipeline._build_graphs', side_effect=AssertionError('Retry rebuilt the ledger')):
            save_alerts(self.admin,execution)
        self.assertEqual(self.plans(),before)
        self.assertEqual(self.admin.execute('SELECT execution_id,build_generation FROM analysis.alert_plans WHERE run_id=%s',(self.run,)).fetchone(),(execution.execution_id,1))

    def test_fenced_run_cannot_prepare(self):
        self.admin.execute('UPDATE analysis.jobs SET execution_id=%s WHERE job_id=%s',(uuid4(),self.job))
        with self.assertRaises(StaleExecution): save_alerts(self.admin,self.execution)
        self.assertEqual(self.plans(),[])

    def test_checkpoint_failure_rolls_back_all_plans(self):
        self.admin.execute("CREATE FUNCTION fail_alert_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.stage='ALERTS' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$")
        self.admin.execute('CREATE TRIGGER fail_alert_checkpoint BEFORE INSERT ON analysis.stage_results FOR EACH ROW EXECUTE FUNCTION fail_alert_checkpoint()')
        try:
            with self.assertRaises(self.psycopg.Error): save_alerts(self.admin,self.execution)
        finally:
            self.admin.execute('DROP TRIGGER fail_alert_checkpoint ON analysis.stage_results')
            self.admin.execute('DROP FUNCTION fail_alert_checkpoint()')
        self.assertEqual(self.plans(),[])

    def test_concurrent_duplicate_delivery_prepares_once(self):
        from concurrent.futures import ThreadPoolExecutor
        def invoke(_):
            with self.psycopg.connect(**self.connect_args) as db: save_alerts(db,self.execution)
        with ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(invoke,range(2)))
        self.assertEqual(len(self.plans()),1)

    def test_no_relation_retains_unassigned_seed(self):
        self.admin.execute('UPDATE analysis.input_transactions SET from_account_id=%s,to_account_id=%s WHERE run_id=%s AND tx_id=%s',(uuid4(),uuid4(),self.run,self.ids[2]))
        save_alerts(self.admin,self.execution)
        self.assertEqual(self.plans(),[])
        artifact = json.loads(self.admin.execute("SELECT artifact FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'",(self.run,)).fetchone()[0])
        self.assertEqual(artifact['unassignedSeedCount'],2)

    def test_low_score_transaction_on_a_seed_account_is_promoted(self):
        # ids[1] scored .1 (below .7) now leaves the seed receiver b: the binary model's dual threshold promotes it.
        from unittest.mock import patch
        from models import registry
        self.admin.execute("UPDATE analysis.input_transactions SET from_account_id=%s,occurred_at='2022-09-02 23:50+09' WHERE run_id=%s AND tx_id=%s",
                           (self.b,self.run,self.ids[1]))
        with patch.dict(registry.DEFAULTS, BINARY=registry.MULTI_FRAUDGT_HGB):
            save_alerts(self.admin,self.execution)
        self.assertEqual(self.artifact()['promotedSeedCount'],1)
        plan, = self.plans()
        seed, = [s for s in plan['evidence']['seeds'] if s['txId']==self.ids[1]]
        self.assertEqual((seed['score'],seed['threshold']),(.1,.7))

    def test_rebuild_increments_generation(self):
        save_alerts(self.admin,self.execution)
        self.admin.execute("DELETE FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'",(self.run,))
        save_alerts(self.admin,self.execution)
        self.assertEqual(self.admin.execute('SELECT build_generation FROM analysis.alert_plans WHERE run_id=%s',(self.run,)).fetchone()[0],2)

    def test_budget_failure_prepares_nothing(self):
        from dataclasses import replace
        from unittest.mock import patch
        from common.worker_transport import ProtocolError
        with patch('alerts.alert_pipeline.POLICY',replace(POLICY,max_edge_visits=1)):
            with self.assertRaisesRegex(ProtocolError,'budget exceeded'): save_alerts(self.admin,self.execution)
        self.assertEqual(self.plans(),[])

    def test_witness_only_change_keeps_the_published_version(self):
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        evidence = plan['evidence']
        evidence['witnesses'] = [dict(kind='PATH',tx_ids=w['tx_ids']) for w in evidence['witnesses']]
        self.publish(evidence)
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        self.assertEqual((plan['action'],plan['reason']),('NOOP','UNCHANGED_CORE_MEMBERS'))
        self.assertIsNone(plan['evidence'])

    def test_changed_member_facts_still_make_a_new_version(self):
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        evidence = plan['evidence']
        evidence['transactions'][0]['amountUsd'] = '7'
        alert = self.publish(evidence)
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        self.assertEqual((plan['action'],plan['targetAlertId']),('UPDATE',alert))
        self.assertEqual(plan['evidence']['transactions'][0]['amountUsd'],'1.000000')

    def test_artifact_records_plan_preparation_steps(self):
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        evidence = plan['evidence']
        evidence['transactions'][0]['amountUsd'] = '7'
        self.publish(evidence)
        save_alerts(self.admin,self.execution)
        artifact = self.artifact()
        timings = artifact['timingsMs']
        self.assertEqual(artifact['planActions'],{'UPDATE':1})
        steps = {key:value for key,value in timings.items() if key.startswith('plan')
                 and key not in ('planPreparation','planGcPause')}
        for step in ('planCaseRead','planGraphRender','planFirstPass','planDigestFetch','planDigestExtend',
                     'planMemberDigest','planSecondPass','planPayloadFetch','planPayloadSerialize','planInsert'):
            self.assertIn(step,steps)
        self.assertLessEqual(sum(steps.values()),timings['planPreparation'])
        counts = artifact['planStepCounts']
        self.assertEqual((counts['caseRead'],counts['graphRender'],counts['insert']),(1,1,1))
        # The member digest reuses the document fetched for composition (one fetch per pass).
        self.assertEqual((counts['digestFetch'],counts['payloadFetch'],counts['memberDigest']),(1,1,1))
        self.assertNotIn('memberFetch',counts)
        self.assertIsInstance(artifact['planGcCollections'],dict)

    def test_duplicate_owned_seeds_stay_with_the_earliest_alert_and_merge(self):
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        first = self.publish(plan['evidence'])
        second = self.publish(plan['evidence'])
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        self.assertEqual((plan['action'],plan['targetAlertId'],plan['caseIds']),('MERGE',first,[first,second]))
        self.assertEqual([s['txId'] for s in plan['evidence']['seeds']],sorted(self.ids[0::2]))
        self.assertEqual(self.artifact()['duplicateOwnedSeedCount'],2)

    def test_legacy_policy_alert_is_frozen(self):
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        evidence = plan['evidence']
        evidence['policyVersion'] = 'flow-evidence-2'
        evidence['witnesses'] = [dict(kind='FLOW',tx_ids=w['tx_ids']) for w in evidence['witnesses']]
        self.publish(evidence)
        save_alerts(self.admin,self.execution)
        plan, = self.plans()
        self.assertEqual((plan['action'],plan['reason']),('NOOP','FROZEN_LEGACY'))
        artifact = self.artifact()
        self.assertEqual(artifact['frozenLegacyCount'],1)
        self.assertEqual(artifact['unassignedReasons'],{'FROZEN_LEGACY':2})

    # ----- Alert generation setting pinned to the run (alerts/alert_policy.py) -----
    def pin(self, version, method='ALGORITHM', **params):
        """Stand in for Spring's AlertInputStep: pin a setting with these values to the run."""
        setting = self.admin.execute(
            "INSERT INTO rules.alert_settings(method,params,policy_version,status,saved_at,applied_at,retired_at)"
            " VALUES(%s,%s::jsonb,%s,'RETIRED',now(),now(),now()) RETURNING setting_id",
            (method, json.dumps(params), version)).fetchone()[0]
        self.admin.execute('UPDATE analysis.runs SET alert_setting_id=%s,alert_policy=%s::jsonb WHERE run_id=%s',
                           (setting, json.dumps(dict(method=method, policyVersion=version, params=params)), self.run))

    def save_pinned(self):
        # save_alerts makes the pinned setting the module policy of its process; restore it for the next test.
        from unittest.mock import patch
        with patch('alerts.alert_pipeline.POLICY', POLICY):
            save_alerts(self.admin, self.execution)

    def test_pinned_setting_is_the_policy_of_the_run(self):
        self.pin('alg-0123456789ab', core_max=32)
        self.save_pinned()
        plan, = self.plans()
        self.assertEqual(plan['action'], 'NEW')
        self.assertEqual((plan['evidence']['policyVersion'], plan['evidence']['policy']['core_max']),
                         ('alg-0123456789ab', 32))
        self.assertEqual(self.artifact()['policyVersion'], 'alg-0123456789ab')

    def test_alert_of_the_previous_setting_is_frozen(self):
        save_alerts(self.admin, self.execution)
        plan, = self.plans()
        self.assertEqual(plan['evidence']['policyVersion'], POLICY.version)
        self.publish(plan['evidence'])
        self.pin('alg-0123456789ab', core_max=32)
        self.save_pinned()
        plan, = self.plans()
        self.assertEqual((plan['action'], plan['reason']), ('NOOP', 'FROZEN_LEGACY'))
        artifact = self.artifact()
        self.assertEqual((artifact['policyVersion'], artifact['frozenLegacyCount']), ('alg-0123456789ab', 1))

    def test_simple_link_setting_groups_seeds_that_share_an_account(self):
        # The two seeds share account a (e -> a at 22:00, a -> b at 23:30).
        self.pin('simple-0123456789ab', 'SIMPLE_LINK', link_gap_us=24 * 3_600_000_000)
        self.save_pinned()
        plan, = self.plans()
        evidence = plan['evidence']
        self.assertEqual((plan['action'], evidence['policyVersion']), ('NEW', 'simple-0123456789ab'))
        self.assertEqual([s['txId'] for s in evidence['seeds']], sorted(self.ids[0::2]))
        self.assertEqual([(w['kind'], w['tx_ids']) for w in evidence['witnesses']],
                         [('SHARED_ACCOUNT', sorted(self.ids[0::2]))])
        # Simple linking adds no CONNECTION and no CONTEXT members.
        self.assertEqual({m['role'] for m in evidence['transactions']}, {'SEED'})
        self.assertEqual(evidence['policy']['link_gap_us'], 24 * 3_600_000_000)
        # An Alert of the algorithm is frozen under the simple setting like under any other.
        self.admin.execute("DELETE FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'", (self.run,))
        self.admin.execute('DELETE FROM analysis.alert_plans WHERE run_id=%s', (self.run,))
        self.admin.execute('UPDATE analysis.runs SET alert_setting_id=NULL,alert_policy=NULL WHERE run_id=%s', (self.run,))
        save_alerts(self.admin, self.execution)
        plan, = self.plans()
        self.publish(plan['evidence'])
        self.pin('simple-0123456789ab', 'SIMPLE_LINK')
        self.save_pinned()
        plan, = self.plans()
        self.assertEqual((plan['action'], plan['reason']), ('NOOP', 'FROZEN_LEGACY'))

    def test_pinned_default_values_do_not_freeze_published_alerts(self):
        save_alerts(self.admin, self.execution)
        plan, = self.plans()
        self.publish(plan['evidence'])
        # The setting screen's default row: same values, so the same policy version as before settings existed.
        self.pin(POLICY.version, core_max=POLICY.core_max, span_max_us=POLICY.span_max_us)
        self.save_pinned()
        plan, = self.plans()
        self.assertNotEqual(plan['reason'], 'FROZEN_LEGACY')
        artifact = self.artifact()
        self.assertEqual((artifact['policyVersion'], artifact['frozenLegacyCount']), (POLICY.version, 0))

    # ----- rule seeds frozen on the run (AlertInputStep.freezeRuleSeeds) -----
    def rule_seeds(self, seeds):
        """Stand in for Spring's AlertInputStep: freeze {tx_id: [rule version ids]} on the run."""
        document = dict(seeds={str(key): versions for key, versions in seeds.items()}, skippedVersionIds=[])
        self.admin.execute('UPDATE analysis.runs SET rule_seeds=%s::jsonb WHERE run_id=%s', (json.dumps(document), self.run))
        self.admin.execute("DELETE FROM analysis.stage_results WHERE run_id=%s AND stage='ALERTS'", (self.run,))
        self.admin.execute('DELETE FROM analysis.alert_plans WHERE run_id=%s', (self.run,))

    def test_rule_seed_joins_the_model_seed_it_is_linked_to(self):
        model, rule = self.ids[0], self.ids[2]      # e -> a at 22:00 (rule), a -> b at 23:30 (model)
        # Far below the threshold and below every promotion floor: only a rule can make it a seed.
        self.admin.execute('UPDATE analysis.scores SET p_laundering=.001 WHERE run_id=%s AND tx_id=%s', (self.run, rule))
        save_alerts(self.admin, self.execution)
        self.assertNotIn(rule, [s['txId'] for plan in self.plans() for s in plan['evidence']['seeds']])
        self.assertEqual(self.artifact()['ruleSeedCount'], 0)

        # A seed outside the input (9999) is ignored; a seed the model chose too is only marked.
        self.rule_seeds({rule: [7], model: [7, 8], 9999999: [7]})
        save_alerts(self.admin, self.execution)
        plan, = self.plans()
        self.assertEqual(plan['action'], 'NEW')
        seeds = {s['txId']: s for s in plan['evidence']['seeds']}
        self.assertEqual(sorted(seeds), sorted((model, rule)))
        self.assertEqual((seeds[rule]['rules'], seeds[model]['rules']), ([7], [7, 8]))
        # Only the seed no model step chose is marked rule-only.
        self.assertEqual((seeds[rule].get('ruleOnly'), seeds[model].get('ruleOnly')), (True, None))
        self.assertLess(seeds[rule]['score'], seeds[rule]['threshold'])
        self.assertEqual({m['txId']: m['role'] for m in plan['evidence']['transactions'] if m['role'] == 'SEED'},
                         {model: 'SEED', rule: 'SEED'})
        artifact = self.artifact()
        self.assertEqual((artifact['ruleSeedCount'], artifact['ruleOnlySeedCount'], artifact['unscoredRuleSeedCount']),
                         (2, 1, 0))

    def test_seed_only_the_model_chose_keeps_its_shape(self):
        # Evidence published before rule seeds existed must not change: no 'rules' key appears.
        self.rule_seeds({})
        save_alerts(self.admin, self.execution)
        plan, = self.plans()
        self.assertTrue(all('rules' not in seed for seed in plan['evidence']['seeds']))

    # ----- new-seed scope (alert_new_seed_design_20261022.md §3) -----
    def move(self, key, time):
        self.admin.execute('UPDATE analysis.input_transactions SET occurred_at=%s WHERE run_id=%s AND tx_id=%s',
                           (time, self.run, key))

    def generator_seeds(self):
        """Run the stage and return the seed ids the generator received."""
        from unittest.mock import patch
        import alerts.alert_pipeline as pipeline
        with patch('alerts.alert_pipeline.build_block_graphs', wraps=pipeline.build_block_graphs) as spy:
            save_alerts(self.admin, self.execution)
        return sorted(spy.call_args.args[1])

    def test_input_older_than_the_window_is_not_read(self):
        # ids[2] (the PASS partner of ids[0]) is 90 days before the run's earliest TARGET.
        self.move(self.ids[1], '2022-09-02 10:00+09')
        self.move(self.ids[2], '2022-06-01 22:00+09')
        self.admin.execute("UPDATE analysis.input_transactions SET input_role='CONTEXT' WHERE run_id=%s AND tx_id=%s",
                           (self.run, self.ids[2]))
        self.admin.execute('DELETE FROM analysis.scores WHERE run_id=%s AND tx_id=%s', (self.run, self.ids[2]))
        self.assertEqual(self.generator_seeds(), [self.ids[0]])
        self.assertEqual(self.plans(), [])
        artifact = self.artifact()
        self.assertEqual(artifact['inputWindowStart'][:10], '2022-07-04')
        self.assertEqual(artifact['unassignedSeedCount'], 1)

    def test_an_earlier_seed_before_the_seed_range_is_context_only(self):
        # Inside the 60-day window but before window start + 240 h: read, never a seed.
        self.move(self.ids[1], '2022-09-02 10:00+09')
        self.move(self.ids[2], '2022-07-08 22:00+09')
        self.admin.execute("UPDATE analysis.input_transactions SET input_role='CONTEXT' WHERE run_id=%s AND tx_id=%s",
                           (self.run, self.ids[2]))
        score = self.admin.execute('SELECT to_jsonb(s) FROM analysis.scores s WHERE run_id=%s AND tx_id=%s',
                                   (self.run, self.ids[2])).fetchone()[0]
        self.admin.execute('DELETE FROM analysis.scores WHERE run_id=%s AND tx_id=%s', (self.run, self.ids[2]))
        # Its score is a frozen earlier score (the window reads them from the score ledger).
        earlier = self.admin.execute("INSERT INTO analysis.runs(run_id,job_id,status) VALUES(gen_random_uuid(),%s,'COMPLETED')"
                                     " RETURNING run_id", (self.job,)).fetchone()[0]
        self.admin.execute("INSERT INTO analysis.input_transactions SELECT %s,tx_id,'TARGET',occurred_at,business_date,from_bank_id,"
                           "to_bank_id,from_account_id,to_account_id,from_owner_id,to_owner_id,amount_received,receiving_currency,"
                           "amount_paid,payment_currency,payment_format,amount_usd,fx_rate_version FROM analysis.input_transactions"
                           " WHERE run_id=%s AND tx_id=%s", (earlier, self.run, self.ids[2]))
        self.admin.execute("INSERT INTO analysis.scores SELECT * FROM jsonb_populate_record(NULL::analysis.scores,%s::jsonb)",
                           (json.dumps(dict(score, run_id=str(earlier))),))
        seq = self.admin.execute("UPDATE analysis.runs SET input_seq=nextval('analysis.input_seq') WHERE run_id=%s RETURNING input_seq",
                                 (self.run,)).fetchone()[0]
        self.admin.execute('INSERT INTO analysis.score_ledger VALUES(%s,%s,%s,NULL)', (self.ids[2], earlier, seq))
        self.assertEqual(self.generator_seeds(), [self.ids[0]])
        self.assertEqual(self.artifact()['seedRangeStart'][:10], '2022-07-18')  # window start + 336 h

    def test_only_alerts_reaching_the_seed_range_are_pinned_and_planned(self):
        save_alerts(self.admin, self.execution)
        plan, = self.plans()
        recent = self.publish(plan['evidence'])
        stale = self.publish(dict(plan['evidence'], summary=dict(plan['evidence']['summary'],
                                                                   lastTxAt='2022-05-01T00:00:00+00:00')))
        save_alerts(self.admin, self.execution)
        artifact = self.artifact()
        self.assertEqual((artifact['pinnedAlertCount'], artifact['plannedAlertCount']), (1, 2))
        plan, = self.plans()
        # The stale Alert still owns the same seeds, so the graph touches it: it is planned
        # (merged into the earliest), but only the recent one was pinned.
        self.assertEqual((plan['action'], sorted(plan['caseIds'])), ('MERGE', sorted([recent, stale])))

    def test_an_alert_outside_the_range_is_not_planned(self):
        self.admin.execute('UPDATE analysis.input_transactions SET from_account_id=%s,to_account_id=%s WHERE run_id=%s AND tx_id=%s',
                           (uuid4(), uuid4(), self.run, self.ids[2]))
        save_alerts(self.admin, self.execution)
        self.assertEqual(self.plans(), [])
        evidence = AlertExtensionTests().evidence([self.ids[1], self.context], [self.ids[1]],
                                                  {self.ids[1]: '2022-04-01T10:00:00+09:00', self.context: '2022-04-01T11:00:00+09:00'})
        self.publish(evidence)
        save_alerts(self.admin, self.execution)
        artifact = self.artifact()
        self.assertEqual((artifact['pinnedAlertCount'], artifact['plannedAlertCount']), (0, 0))
        self.assertEqual(self.plans(), [])


    def test_an_open_alert_with_a_changed_member_is_planned_outside_the_range(self):
        from alerts.alert_scope import Scope
        evidence = AlertExtensionTests().evidence([self.ids[1], self.context], [self.ids[1]],
                                                  {self.ids[1]: '2022-04-01T10:00:00+09:00', self.context: '2022-04-01T11:00:00+09:00'})
        alert = self.publish(evidence)
        previous = self.admin.execute("INSERT INTO analysis.runs(run_id,job_id,status,input_seq) VALUES(gen_random_uuid(),%s,"
                                      "'COMPLETED',nextval('analysis.input_seq')) RETURNING input_seq", (self.job,)).fetchone()[0]
        current = self.admin.execute("UPDATE analysis.runs SET input_seq=nextval('analysis.input_seq') WHERE run_id=%s"
                                     " RETURNING input_seq", (self.run,)).fetchone()[0]
        scope = Scope(self.admin, self.run)
        self.assertEqual((scope.previous_seq, scope.planned(self.admin, [], set())), (previous, set()))
        # A corrected member: its input ledger version opened after the previous run.
        row = dict(self.template, tx_id=self.context)
        self.admin.execute("INSERT INTO analysis.input_ledger SELECT * FROM jsonb_populate_record(NULL::analysis.input_ledger,%s::jsonb)",
                           (json.dumps(dict({k: v for k, v in row.items() if k not in ('run_id', 'input_role')},
                                            valid_from_seq=current, valid_to_seq=None)),))
        self.assertEqual(Scope(self.admin, self.run).planned(self.admin, [], set()), {alert})

    def test_scope_leaves_the_planner_setting_as_it_found_it(self):
        from alerts.alert_scope import Scope
        with self.admin.transaction():
            self.admin.execute("SET LOCAL enable_seqscan=on")
            Scope(self.admin, self.run)
            self.assertEqual(self.admin.execute("SHOW enable_seqscan").fetchone()[0], 'on')


class AlertExtensionTests(unittest.TestCase):
    def test_coverage_calendar_is_not_repeated_for_every_seed(self):
        from alerts.alert_pipeline import _coverage
        result = _coverage([dict(txId=key) for key in range(4096)], {'2023-09-01': dict(complete=True)})
        self.assertEqual(len(result), 1)
        self.assertEqual(len(result[0]['txIds']), 4096)
        self.assertEqual(result[0]['days'], [dict(businessDate='2023-09-01', complete=True)])

    def evidence(self, ids, seeds, times=None):
        from alerts.alert_pipeline import _evidence
        from alerts.flow_graph import FlowGraph, Witness
        from decimal import Decimal
        rows={key:dict(occurred_at=datetime.fromisoformat((times or {}).get(key,'2022-09-02T10:00:00+09:00')),
            from_account_id='a',to_account_id='b',from_bank_id=12,to_bank_id=70,
            amount_received=Decimal(1),receiving_currency='USD',amount_paid=Decimal(1),
            payment_currency='USD',amount_usd=Decimal(1),payment_format='ACH') for key in ids}
        seed_info={key:dict(txId=key,occurredAt=rows[key]['occurred_at'].isoformat(),score=.9,threshold=.7) for key in seeds}
        witnesses = (Witness('REPEAT', tuple(ids)),)
        return _evidence(FlowGraph(tuple(seeds), tuple(k for k in ids if k not in seeds), (), witnesses, ()), rows,
            {key:dict(p_laundering=.9) for key in seeds}, seed_info)


    def test_split_candidates_extend_one_existing_case_and_keep_prior_members(self):
        from alerts.alert_pipeline import _extend
        old=self.evidence([1,2,3],[1,2])
        new=_extend(old,[self.evidence([1,4],[1]),self.evidence([2,5],[2])])
        self.assertEqual([m['txId'] for m in new['transactions']],[1,2,3,4,5])
        self.assertEqual([s['txId'] for s in new['seeds']],[1,2])
        self.assertEqual(len(old['transactions']),3)

    def test_evidence_grows_to_core_max_and_fails_beyond(self):
        from alerts.alert_pipeline import _extend, POLICY
        from common.worker_transport import ProtocolError
        old=self.evidence(list(range(1,POLICY.core_max)),[1])
        result=_extend(old,[self.evidence([1,POLICY.core_max],[1,POLICY.core_max])])
        self.assertEqual(len(result['transactions']),POLICY.core_max)
        self.assertEqual([s['txId'] for s in result['seeds']],[1,POLICY.core_max])
        with self.assertRaisesRegex(ProtocolError,'exceeds graph budget'):
            _extend(result,[self.evidence([1,POLICY.core_max+1],[1])])
        old=self.evidence([1,2],[1],{1:'2022-09-01T00:00:00+09:00',2:'2022-09-02T00:00:00+09:00'})
        result=_extend(old,[self.evidence([2,3],[2],{2:'2022-09-02T00:00:00+09:00',3:'2022-09-03T00:01:00+09:00'})])
        self.assertEqual([m['txId'] for m in result['transactions']],[1,2,3])
        self.assertNotIn('MERGE_LIMIT',result['limits'])

    def test_connection_promoted_to_seed_gets_new_score_only_in_new_version(self):
        from alerts.alert_pipeline import _extend
        old=self.evidence([1,2],[1])
        result=_extend(old,[self.evidence([1,2],[1,2])])
        self.assertIsNone(old['transactions'][1]['scores'])
        self.assertEqual(result['transactions'][1]['role'],'SEED')
        self.assertEqual(result['transactions'][1]['scores']['p_laundering'],.9)

    def test_semantic_fingerprint_tracks_scores_facts_policy_and_witnesses(self):
        from alerts.alert_pipeline import _fingerprint
        from copy import deepcopy
        old = self.evidence([1, 2], [1])
        for section, key, value in [('policy', 'core_max', 1),
                                     ('transactions', 'amountUsd', '2'),
                                     ('seeds', 'score', .95),
                                     ('witnesses', 'kind', 'FLOW')]:
            changed = deepcopy(old)
            target = changed[section]
            (target[0] if isinstance(target, list) else target)[key] = value
            self.assertNotEqual(_fingerprint(old), _fingerprint(changed))

    def test_light_rendering_keeps_both_digests_of_the_full_document(self):
        from alerts.alert_pipeline import _evidence, _extend, _fingerprint, _member_digest
        from decimal import Decimal
        from alerts.flow_graph import FlowGraph, Witness
        full = self.evidence([1, 2, 3], [1, 3])
        rows = {m['txId']: dict(occurred_at=datetime.fromisoformat(m['occurredAt']), from_account_id=m['fromAccountId'],
                    to_account_id=m['toAccountId'], from_bank_id=m['fromBankId'], to_bank_id=m['toBankId'],
                    amount_received=m['amountReceived'], receiving_currency=m['receivingCurrency'],
                    amount_paid=m['amountPaid'], payment_currency=m['paymentCurrency'],
                    amount_usd=Decimal(m['amountUsd']), payment_format=m['paymentFormat'])
                for m in full['transactions']}
        graph = FlowGraph((1, 3), (2,), (), (Witness('REPEAT', (1, 2, 3)),), (), (Witness('BOUNDARY_PASS', (1, 9)),))
        seeds = {s['txId']: s for s in full['seeds']}
        args = (graph, rows, {key: dict(p_laundering=.9) for key in (1, 3)}, seeds)
        light, heavy = _evidence(*args, light=True), _evidence(*args)
        self.assertNotIn('graph', light)
        self.assertNotIn('summary', light)
        self.assertEqual((_fingerprint(light), _member_digest(light)), (_fingerprint(heavy), _member_digest(heavy)))
        addition = self.evidence([1, 4], [1, 4])
        light, heavy = _extend(full, [addition], light=True), _extend(full, [addition])
        self.assertNotIn('graph', light)
        self.assertEqual((_fingerprint(light), _member_digest(light)), (_fingerprint(heavy), _member_digest(heavy)))

    def test_new_version_updates_facts_without_mutating_previous_document(self):
        from alerts.alert_pipeline import _extend
        old = self.evidence([1, 2], [1])
        addition = self.evidence([1, 2], [1])
        addition['transactions'][1]['amountUsd'] = '7'
        result = _extend(old, [addition])
        self.assertEqual(old['transactions'][1]['amountUsd'], '1')
        self.assertEqual(result['transactions'][1]['amountUsd'], '7')
        self.assertEqual(result['summary']['totalAmountUsd'], '8')

    def test_historical_seed_score_and_role_stay_consistent_when_new_graph_has_it_as_connection(self):
        from alerts.alert_pipeline import _extend
        old = self.evidence([1, 2], [1])
        addition = self.evidence([1, 2], [2])
        result = _extend(old, [addition])
        self.assertEqual(result['transactions'][0]['scores']['p_laundering'], .9)
        self.assertEqual(result['seeds'][0]['score'], .9)

    def test_database_adapter_preserves_microseconds_and_public_account_identity(self):
        from alerts.alert_pipeline import _build_graphs
        from alerts.flow_graph import Witness
        from decimal import Decimal
        rows = {101: dict(occurred_at=datetime.fromisoformat('2022-09-02T10:00:00.000001+09:00'),
                         from_bank_id=1, to_bank_id=2, from_account_id='a', to_account_id='b', amount_usd=Decimal('1000')),
                209: dict(occurred_at=datetime.fromisoformat('2022-09-02T10:00:00.000002+09:00'),
                         from_bank_id=2, to_bank_id=3, from_account_id='b', to_account_id='c', amount_usd=Decimal('990'))}
        batch = _build_graphs(rows, [101, 209])
        self.assertEqual(batch.graphs[0].witnesses, (Witness('PASS', (101, 209)),))
        self.assertEqual(batch.account_keys[2], (2, 'b'))
        rows[209]['from_bank_id'] = 7
        self.assertFalse(_build_graphs(rows, [101, 209]).graphs)
        rows[209]['from_bank_id'] = 2
        del rows[209]['amount_usd']  # an unknown amount never passes
        self.assertFalse(_build_graphs(rows, [101, 209]).graphs)

    def test_context_query_names_focal_accounts_and_padded_window(self):
        from alerts.alert_pipeline import _build_graphs, _evidence, POLICY
        from alerts.flow_graph import Witness
        from decimal import Decimal
        base = datetime.fromisoformat('2022-09-02T10:00:00+09:00')
        rows = {key: dict(occurred_at=base + timedelta(hours=6 * i), from_bank_id=1, to_bank_id=2,
                          from_account_id='hub', to_account_id=f'r{i}', amount_received=Decimal(1),
                          receiving_currency='USD', amount_paid=Decimal(1), payment_currency='USD',
                          amount_usd=Decimal(1000), payment_format='ACH')
                for i, key in enumerate((301, 302))}
        batch = _build_graphs(rows, [301, 302])
        graph, = batch.graphs
        self.assertEqual(graph.witnesses, (Witness('STAR_OUT', (301, 302)),))
        seed_info = {key: dict(txId=key, occurredAt=rows[key]['occurred_at'].isoformat(), score=.9, threshold=.7)
                     for key in rows}
        doc = _evidence(graph, rows, {key: dict(p_laundering=.9) for key in rows}, seed_info, batch.account_keys)
        self.assertEqual(doc['contextQuery']['focalAccounts'], [dict(bankId=1, accountId='hub')])
        pad = timedelta(microseconds=POLICY.context_pad_us)
        self.assertEqual(doc['contextQuery']['firstAt'], (base - pad).astimezone(timezone.utc).isoformat())
        self.assertEqual(doc['contextQuery']['lastAt'], (base + timedelta(hours=6) + pad).astimezone(timezone.utc).isoformat())
        self.assertEqual(doc['policyVersion'], 'block-pin-3')
        self.assertEqual(doc['summary']['txCount'], 2)

    def test_neighbour_transactions_render_as_context_members(self):
        from alerts.alert_pipeline import _build_graphs, _evidence
        from decimal import Decimal
        base = datetime.fromisoformat('2022-09-02T10:00:00+09:00')
        # One bank: an account is (bank, account), so the spoke r1 is the same account on both sides.
        rows = {key: dict(occurred_at=base + timedelta(hours=hours), from_bank_id=1, to_bank_id=1,
                          from_account_id=sender, to_account_id=receiver, amount_received=Decimal(1),
                          receiving_currency='USD', amount_paid=Decimal(1), payment_currency='USD',
                          amount_usd=Decimal(1000), payment_format='ACH')
                for key, hours, sender, receiver in ((301, 0, 'hub', 'r0'), (302, 6, 'hub', 'r1'),
                                                     (303, 20, 'r1', 'x'), (304, 40, 'hub', 'y'))}
        batch = _build_graphs(rows, [301, 302])
        graph, = batch.graphs
        self.assertEqual(graph.context_ids, (303,))
        seed_info = {key: dict(txId=key, occurredAt=rows[key]['occurred_at'].isoformat(), score=.9, threshold=.7)
                     for key in (301, 302)}
        doc = _evidence(graph, rows, {301: dict(p_laundering=.9), 302: dict(p_laundering=.9)}, seed_info,
                        batch.account_keys)
        roles = {m['txId']: (m['role'], m['includedReasons']) for m in doc['transactions']}
        self.assertEqual(roles[303], ('CONTEXT', ['CONTEXT']))
        self.assertEqual(sorted(roles), [301, 302, 303])
        self.assertEqual([s['txId'] for s in doc['seeds']], [301, 302])

    def test_links_follow_the_current_run_and_stay_out_of_the_fingerprint(self):
        from alerts.alert_pipeline import _extend, _fingerprint, _member_digest
        old = self.evidence([1, 2], [1])
        old['boundaryWitnesses'] = [dict(kind='BOUNDARY_PASS', tx_ids=[1, 9])]
        addition = self.evidence([1, 2], [1])
        addition['boundaryWitnesses'] = [dict(kind='BOUNDARY_SAME_FOCAL', tx_ids=[2, 8])]
        result = _extend(old, [addition])
        self.assertEqual(result['boundaryWitnesses'], [dict(kind='BOUNDARY_SAME_FOCAL', tx_ids=[2, 8])])
        plain = self.evidence([1, 2], [1])
        self.assertEqual(_fingerprint(plain), _fingerprint(old))
        self.assertEqual(_member_digest(plain), _member_digest(old))
        # Relation witnesses change the fingerprint but not the member digest.
        other = self.evidence([1, 2], [1])
        other['witnesses'] = [dict(kind='PATH', tx_ids=[1, 2])]
        other['transactions'][0]['includedReasons'] = ['PATH', 'SEED']
        self.assertNotEqual(_fingerprint(plain), _fingerprint(other))
        self.assertEqual(_member_digest(plain), _member_digest(other))
        scored = self.evidence([1, 2], [1])
        scored['transactions'][1]['amountUsd'] = '7'
        self.assertNotEqual(_member_digest(plain), _member_digest(scored))


if __name__=='__main__': unittest.main()
